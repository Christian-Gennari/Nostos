using Nostos.Backend.Services.Ai;

namespace Nostos.Product.Alignment;

/// <summary>One normalized spoken token positioned on the audiobook timeline.</summary>
public readonly record struct TimedTranscriptToken(
    string Value,
    long StartMs,
    long EndMs);

/// <summary>One transcribed audio chunk with its global timeline span and non-overlapping owned span.</summary>
public sealed record SyncTranscriptChunk(
    double ChunkStartSeconds,
    double ChunkDurationSeconds,
    double OwnedStartSeconds,
    double OwnedEndSeconds,
    SttResult Transcript);

/// <summary>
/// Pure-C# monotonic forced aligner that maps timestamped transcript tokens
/// onto EPUB sentences and emits monotonic <see cref="SyncMapCue"/> entries
/// plus unaligned <see cref="SyncMapGap"/> spans.
/// </summary>
public static class SyncMapAligner
{
    private const int MaxShingleFrequency = 10;
    private const int MaxDpRegionTokens = 1600;
    private const int MinBandHalfWidth = 36;
    private const int MaxBandHalfWidth = 180;
    private const int EdgeMarginTokens = 120;
    private const double MinSentenceConfidence = 0.34;
    private const int MaxInterpolatedGapSentences = 2;
    private const long MaxInterpolatedGapMs = 15_000;
    private const long MinReportedGapMs = 3_000;

    private readonly record struct BookTokenRef(string Value, int SentenceIndex);
    private readonly record struct AnchorPair(int TranscriptIndex, int BookIndex);

    /// <summary>
    /// Converts transcribed chunks (which may overlap by a few seconds at boundaries)
    /// into a strictly ordered, deduplicated list of <see cref="TimedTranscriptToken"/>s.
    /// Prefers word-level timestamps, falls back to segment-level timestamps, and
    /// finally distributes linearly across chunk duration if only plain text was returned.
    /// </summary>
    public static IReadOnlyList<TimedTranscriptToken> ExtractTimedTokens(
        IReadOnlyList<SyncTranscriptChunk> chunks)
    {
        ArgumentNullException.ThrowIfNull(chunks);

        var ordered = chunks
            .OrderBy(c => c.OwnedStartSeconds)
            .ThenBy(c => c.ChunkStartSeconds)
            .ToList();

        var result = new List<TimedTranscriptToken>();

        foreach (var chunk in ordered)
        {
            var chunkStartMs = ToMs(chunk.ChunkStartSeconds);
            var ownedStartMs = ToMs(chunk.OwnedStartSeconds);
            var ownedEndMs = ToMs(chunk.OwnedEndSeconds);
            var chunkTokens = ExtractChunkTokens(
                chunk.Transcript,
                chunkStartMs,
                Math.Max(0.1, chunk.ChunkDurationSeconds));

            foreach (var token in chunkTokens)
            {
                var midpoint = token.StartMs + (token.EndMs - token.StartMs) / 2;
                if (midpoint < ownedStartMs || midpoint >= ownedEndMs)
                    continue;

                result.Add(token);
            }
        }

        result.Sort((a, b) =>
        {
            var cmp = a.StartMs.CompareTo(b.StartMs);
            return cmp != 0 ? cmp : a.EndMs.CompareTo(b.EndMs);
        });

        return result;
    }

    private static List<TimedTranscriptToken> ExtractChunkTokens(
        SttResult transcript,
        long chunkStartMs,
        double chunkDurationSeconds)
    {
        var tokens = new List<TimedTranscriptToken>();

        if (transcript.Words is { Count: > 0 })
        {
            foreach (var word in transcript.Words)
            {
                var split = AlignmentTokens.Split(word.Word);
                if (split.Count == 0)
                    continue;

                var startMs = chunkStartMs + ToMs(word.StartSeconds);
                var endMs = Math.Max(startMs + 20, chunkStartMs + ToMs(word.EndSeconds));
                DistributeTokens(tokens, split, startMs, endMs);
            }

            if (tokens.Count > 0)
                return tokens;
        }

        if (transcript.Segments is { Count: > 0 })
        {
            foreach (var segment in transcript.Segments)
            {
                var split = AlignmentTokens.Split(segment.Text);
                if (split.Count == 0)
                    continue;

                var startMs = chunkStartMs + ToMs(segment.StartSeconds);
                var endMs = Math.Max(startMs + 50, chunkStartMs + ToMs(segment.EndSeconds));
                DistributeTokens(tokens, split, startMs, endMs);
            }

            if (tokens.Count > 0)
                return tokens;
        }

        if (!string.IsNullOrWhiteSpace(transcript.Text))
        {
            var split = AlignmentTokens.Split(transcript.Text);
            if (split.Count > 0)
            {
                var duration = transcript.DurationSeconds is > 0
                    ? transcript.DurationSeconds.Value
                    : chunkDurationSeconds;
                var endMs = Math.Max(chunkStartMs + 100, chunkStartMs + ToMs(duration));
                DistributeTokens(tokens, split, chunkStartMs, endMs);
            }
        }

        return tokens;
    }

    private static void DistributeTokens(
        List<TimedTranscriptToken> destination,
        List<AlignmentToken> split,
        long startMs,
        long endMs)
    {
        if (split.Count == 1)
        {
            destination.Add(new TimedTranscriptToken(split[0].Value, startMs, endMs));
            return;
        }

        var totalWeight = 0;
        foreach (var t in split)
            totalWeight += Math.Max(1, t.Value.Length);

        var span = Math.Max(1L, endMs - startMs);
        var acc = 0;
        for (var i = 0; i < split.Count; i++)
        {
            var weight = Math.Max(1, split[i].Value.Length);
            var tStart = startMs + (long)Math.Round(span * (acc / (double)totalWeight));
            acc += weight;
            var tEnd = i == split.Count - 1
                ? endMs
                : Math.Max(tStart + 10, startMs + (long)Math.Round(span * (acc / (double)totalWeight)));

            destination.Add(new TimedTranscriptToken(split[i].Value, tStart, Math.Max(tStart, tEnd)));
        }
    }

    public static SyncMapDocument Align(
        Guid textBookId,
        Guid audioBookId,
        string textRevision,
        string audioRevision,
        string generatorVersion,
        double totalAudioSeconds,
        bool isPartial,
        IReadOnlyList<SyncBookSentence> sentences,
        IReadOnlyList<TimedTranscriptToken> transcriptTokens,
        double? transcribedAudioSeconds = null)
    {
        var totalAudioMs = Math.Max(0L, ToMs(totalAudioSeconds));

        if (sentences.Count == 0 || transcriptTokens.Count == 0)
        {
            var emptyGaps = totalAudioMs >= MinReportedGapMs
                ? new[] { new SyncMapGap(0, totalAudioMs, isPartial ? "pending" : "unaligned") }
                : Array.Empty<SyncMapGap>();

            return new SyncMapDocument(
                Version: SyncMapSchema.CurrentVersion,
                TextBookId: textBookId,
                AudioBookId: audioBookId,
                TextRevision: textRevision,
                AudioRevision: audioRevision,
                GeneratorVersion: generatorVersion,
                IsPartial: isPartial,
                TotalAudioSeconds: totalAudioSeconds,
                CoverageRatio: 0,
                Cues: Array.Empty<SyncMapCue>(),
                Gaps: emptyGaps);
        }

        // Flatten book tokens with sentence back-pointers.
        var bookTokens = new List<BookTokenRef>();
        for (var s = 0; s < sentences.Count; s++)
        {
            foreach (var tok in sentences[s].Tokens)
            {
                bookTokens.Add(new BookTokenRef(tok.Value, s));
            }
        }

        if (bookTokens.Count == 0)
        {
            return new SyncMapDocument(
                SyncMapSchema.CurrentVersion,
                textBookId,
                audioBookId,
                textRevision,
                audioRevision,
                generatorVersion,
                isPartial,
                totalAudioSeconds,
                0,
                Array.Empty<SyncMapCue>(),
                Array.Empty<SyncMapGap>());
        }

        // 1. Coarse anchor discovery using trigram (or 4-char CJK) shingles + monotonic LIS.
        var shingleSize = IsMostlyUnspaced(bookTokens) ? 4 : 3;
        var anchors = FindMonotonicAnchors(transcriptTokens, bookTokens, shingleSize);

        // 2. Banded DP alignment between anchors to produce matched (bookTokenIdx -> transcriptTokenIdx).
        var bookToTranscript = new int[bookTokens.Count];
        Array.Fill(bookToTranscript, -1);

        if (anchors.Count == 0)
        {
            // Short book or short excerpt without 3-word exact anchors: attempt direct DP if small enough.
            if (transcriptTokens.Count <= MaxDpRegionTokens && bookTokens.Count <= MaxDpRegionTokens)
            {
                AlignRegionBanded(
                    transcriptTokens, 0, transcriptTokens.Count,
                    bookTokens, 0, bookTokens.Count,
                    bookToTranscript);
            }
        }
        else
        {
            // Leading margin before first anchor.
            var first = anchors[0];
            var leadTStart = Math.Max(0, first.TranscriptIndex - EdgeMarginTokens);
            var leadBStart = Math.Max(0, first.BookIndex - EdgeMarginTokens);
            if (first.TranscriptIndex > leadTStart && first.BookIndex > leadBStart)
            {
                AlignRegionBanded(
                    transcriptTokens, leadTStart, first.TranscriptIndex,
                    bookTokens, leadBStart, first.BookIndex,
                    bookToTranscript);
            }

            // Stamp anchors themselves and align each inter-anchor gap.
            for (var a = 0; a < anchors.Count; a++)
            {
                var cur = anchors[a];
                for (var k = 0; k < shingleSize; k++)
                {
                    if (cur.BookIndex + k < bookTokens.Count && cur.TranscriptIndex + k < transcriptTokens.Count)
                        bookToTranscript[cur.BookIndex + k] = cur.TranscriptIndex + k;
                }

                if (a + 1 >= anchors.Count)
                    continue;

                var next = anchors[a + 1];
                var tFrom = cur.TranscriptIndex + shingleSize;
                var tTo = next.TranscriptIndex;
                var bFrom = cur.BookIndex + shingleSize;
                var bTo = next.BookIndex;

                if (tTo <= tFrom || bTo <= bFrom)
                    continue;

                var tLen = tTo - tFrom;
                var bLen = bTo - bFrom;
                if (tLen <= MaxDpRegionTokens && bLen <= MaxDpRegionTokens)
                {
                    AlignRegionBanded(
                        transcriptTokens, tFrom, tTo,
                        bookTokens, bFrom, bTo,
                        bookToTranscript);
                }
            }

            // Trailing margin after last anchor.
            var last = anchors[^1];
            var trailTStart = Math.Min(transcriptTokens.Count, last.TranscriptIndex + shingleSize);
            var trailTEnd = Math.Min(transcriptTokens.Count, trailTStart + EdgeMarginTokens);
            var trailBStart = Math.Min(bookTokens.Count, last.BookIndex + shingleSize);
            var trailBEnd = Math.Min(bookTokens.Count, trailBStart + EdgeMarginTokens);
            if (trailTEnd > trailTStart && trailBEnd > trailBStart)
            {
                AlignRegionBanded(
                    transcriptTokens, trailTStart, trailTEnd,
                    bookTokens, trailBStart, trailBEnd,
                    bookToTranscript);
            }
        }

        // 3. Project matched book tokens to sentence cues.
        var cues = ProjectSentenceCues(sentences, bookTokens, transcriptTokens, bookToTranscript);

        // 4. Compute coverage ratio and unaligned gaps.
        var gaps = ComputeGaps(cues, totalAudioMs, isPartial);
        var coveredMs = 0L;
        foreach (var cue in cues)
            coveredMs += Math.Max(0L, cue.EndMs - cue.StartMs);

        var denominatorMs = transcribedAudioSeconds is > 0
            ? Math.Max(1L, ToMs(transcribedAudioSeconds.Value))
            : Math.Max(1L, totalAudioMs);

        var coverageRatio = Math.Clamp(coveredMs / (double)denominatorMs, 0d, 1d);

        return new SyncMapDocument(
            Version: SyncMapSchema.CurrentVersion,
            TextBookId: textBookId,
            AudioBookId: audioBookId,
            TextRevision: textRevision,
            AudioRevision: audioRevision,
            GeneratorVersion: generatorVersion,
            IsPartial: isPartial,
            TotalAudioSeconds: totalAudioSeconds,
            CoverageRatio: Math.Round(coverageRatio, 4),
            Cues: cues,
            Gaps: gaps);
    }

    /// <summary>
    /// Binary search for the cue covering <paramref name="audioMs"/> (or within a
    /// brief tolerance when audio sits right between two adjacent sentences).
    /// </summary>
    public static SyncMapCue? LookupByAudioMs(
        SyncMapDocument document,
        long audioMs,
        long gapToleranceMs = 1500)
    {
        var cues = document.Cues;
        if (cues.Count == 0 || audioMs < 0)
            return null;

        var lo = 0;
        var hi = cues.Count - 1;
        var candidate = -1;

        while (lo <= hi)
        {
            var mid = lo + ((hi - lo) >> 1);
            if (cues[mid].StartMs <= audioMs)
            {
                candidate = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }

        if (candidate >= 0)
        {
            var cue = cues[candidate];
            if (audioMs <= cue.EndMs)
                return cue;

            // Brief pause between consecutive aligned sentences.
            if (audioMs - cue.EndMs <= gapToleranceMs)
                return cue;
        }

        if (candidate + 1 < cues.Count)
        {
            var next = cues[candidate + 1];
            if (next.StartMs - audioMs <= gapToleranceMs)
                return next;
        }

        return null;
    }

    /// <summary>
    /// Binary search for the audio timestamp (in seconds) corresponding to a
    /// global text offset in the EPUB.
    /// </summary>
    public static double? LookupByGlobalTextOffset(
        SyncMapDocument document,
        int globalTextOffset,
        int maxDistanceChars = 400)
    {
        var cues = document.Cues;
        if (cues.Count == 0 || globalTextOffset < 0)
            return null;

        // Cues are monotonically ordered by book position (GlobalStartOffset).
        var lo = 0;
        var hi = cues.Count - 1;
        var candidate = -1;

        while (lo <= hi)
        {
            var mid = lo + ((hi - lo) >> 1);
            if (cues[mid].GlobalStartOffset <= globalTextOffset)
            {
                candidate = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }

        if (candidate >= 0)
        {
            var cue = cues[candidate];
            if (globalTextOffset <= cue.GlobalEndOffset)
                return cue.StartMs / 1000d;

            if (globalTextOffset - cue.GlobalEndOffset <= maxDistanceChars)
                return cue.StartMs / 1000d;
        }

        if (candidate + 1 < cues.Count)
        {
            var next = cues[candidate + 1];
            if (next.GlobalStartOffset - globalTextOffset <= maxDistanceChars)
                return next.StartMs / 1000d;
        }

        return null;
    }

    private static List<AnchorPair> FindMonotonicAnchors(
        IReadOnlyList<TimedTranscriptToken> transcript,
        List<BookTokenRef> book,
        int shingleSize)
    {
        if (transcript.Count < shingleSize || book.Count < shingleSize)
            return [];

        // Build inverted index of shingles in the book.
        var index = new Dictionary<string, List<int>>(StringComparer.Ordinal);
        for (var b = 0; b <= book.Count - shingleSize; b++)
        {
            var key = MakeShingleKey(book, b, shingleSize);
            if (!index.TryGetValue(key, out var list))
                index[key] = list = [];

            if (list.Count <= MaxShingleFrequency)
                list.Add(b);
        }

        // Collect candidate (transcriptIdx, bookIdx) pairs for rare/unique shingles.
        // When a shingle occurs multiple times (up to MaxShingleFrequency), emit candidates
        // in descending bookIdx order for the same transcriptIdx so strictly-increasing LIS
        // picks at most one bookIdx per transcriptIdx.
        var candidates = new List<AnchorPair>();
        for (var t = 0; t <= transcript.Count - shingleSize; t++)
        {
            var key = MakeShingleKey(transcript, t, shingleSize);
            if (!index.TryGetValue(key, out var positions) || positions.Count > MaxShingleFrequency)
                continue;

            for (var p = positions.Count - 1; p >= 0; p--)
            {
                candidates.Add(new AnchorPair(t, positions[p]));
            }
        }

        if (candidates.Count == 0)
            return [];

        // Patience-sorting LIS on BookIndex (strictly increasing in both TranscriptIndex and BookIndex).
        var tailIndices = new List<int>();
        var tailBookPos = new List<int>();
        var prev = new int[candidates.Count];
        Array.Fill(prev, -1);

        for (var i = 0; i < candidates.Count; i++)
        {
            var bPos = candidates[i].BookIndex;
            var pos = tailBookPos.BinarySearch(bPos);
            if (pos < 0)
                pos = ~pos;

            if (pos == tailBookPos.Count)
            {
                tailBookPos.Add(bPos);
                tailIndices.Add(i);
            }
            else
            {
                tailBookPos[pos] = bPos;
                tailIndices[pos] = i;
            }

            if (pos > 0)
                prev[i] = tailIndices[pos - 1];
        }

        var chain = new List<AnchorPair>(tailIndices.Count);
        for (var cur = tailIndices[^1]; cur >= 0; cur = prev[cur])
            chain.Add(candidates[cur]);

        chain.Reverse();

        // Remove overlapping or implausibly skewed outlier anchors.
        var filtered = new List<AnchorPair>(chain.Count);
        foreach (var anchor in chain)
        {
            if (filtered.Count > 0)
            {
                var last = filtered[^1];
                if (anchor.TranscriptIndex < last.TranscriptIndex + shingleSize ||
                    anchor.BookIndex < last.BookIndex + shingleSize)
                {
                    continue;
                }
            }

            filtered.Add(anchor);
        }

        return PruneIsolatedOutliers(filtered);
    }

    /// <summary>
    /// Drops isolated single anchors that sit far away from the dominant
    /// diagonal (e.g. a stray phrase match inside a narrator intro or outro).
    /// </summary>
    private static List<AnchorPair> PruneIsolatedOutliers(List<AnchorPair> anchors)
    {
        if (anchors.Count <= 2)
            return anchors;

        var kept = new List<AnchorPair>(anchors.Count);
        for (var i = 0; i < anchors.Count; i++)
        {
            var cur = anchors[i];
            var supported = false;

            if (i > 0 && IsLocallyConsistent(anchors[i - 1], cur))
                supported = true;
            if (i + 1 < anchors.Count && IsLocallyConsistent(cur, anchors[i + 1]))
                supported = true;

            if (supported)
                kept.Add(cur);
        }

        return kept;
    }

    private static bool IsLocallyConsistent(AnchorPair a, AnchorPair b)
    {
        var dt = b.TranscriptIndex - a.TranscriptIndex;
        var db = b.BookIndex - a.BookIndex;
        if (dt <= 0 || db <= 0)
            return false;

        // Within a local neighborhood, spoken tokens and book tokens progress at
        // roughly similar counts (allowing up to 4x expansion/compression for
        // skipped footnotes, numbers, or brief narrator asides).
        var ratio = dt / (double)db;
        return ratio is >= 0.2 and <= 5.0 && dt <= 2500 && db <= 2500;
    }

    private static void AlignRegionBanded(
        IReadOnlyList<TimedTranscriptToken> transcript,
        int tStart,
        int tEnd,
        List<BookTokenRef> book,
        int bStart,
        int bEnd,
        int[] bookToTranscript)
    {
        var n = tEnd - tStart;
        var m = bEnd - bStart;
        if (n <= 0 || m <= 0)
            return;

        var halfBand = Math.Clamp(Math.Abs(n - m) + MinBandHalfWidth, MinBandHalfWidth, MaxBandHalfWidth);
        var bandWidth = halfBand * 2 + 1;

        const int negInf = -1_000_000;
        var prevRow = new int[bandWidth];
        var currRow = new int[bandWidth];
        // Backpointers: 1 = diagonal (match/sub), 2 = up (skip transcript), 3 = left (skip book)
        var trace = new byte[(n + 1) * bandWidth];

        Array.Fill(prevRow, negInf);

        int Center(int i) => (int)Math.Round(i * (m / (double)n));

        // Initialize row 0.
        var c0 = Center(0);
        for (var d = 0; d < bandWidth; d++)
        {
            var j = c0 - halfBand + d;
            if (j >= 0 && j <= m)
            {
                prevRow[d] = -j;
                trace[d] = j > 0 ? (byte)3 : (byte)0;
            }
        }

        for (var i = 1; i <= n; i++)
        {
            Array.Fill(currRow, negInf);
            var ci = Center(i);
            var cPrev = Center(i - 1);
            var tVal = transcript[tStart + i - 1].Value;
            var rowOffset = i * bandWidth;

            for (var d = 0; d < bandWidth; d++)
            {
                var j = ci - halfBand + d;
                if (j < 0 || j > m)
                    continue;

                var best = negInf;
                byte dir = 0;

                // Up: (i-1, j) — skip transcript token
                var upD = j - (cPrev - halfBand);
                if (upD >= 0 && upD < bandWidth && prevRow[upD] > negInf / 2)
                {
                    var score = prevRow[upD] - 1;
                    if (score > best)
                    {
                        best = score;
                        dir = 2;
                    }
                }

                // Left: (i, j-1) — skip book token
                if (d > 0 && currRow[d - 1] > negInf / 2)
                {
                    var score = currRow[d - 1] - 1;
                    if (score > best)
                    {
                        best = score;
                        dir = 3;
                    }
                }

                // Diagonal: (i-1, j-1) — match or substitute
                if (j > 0)
                {
                    var diagD = (j - 1) - (cPrev - halfBand);
                    if (diagD >= 0 && diagD < bandWidth && prevRow[diagD] > negInf / 2)
                    {
                        var bVal = book[bStart + j - 1].Value;
                        var delta = ScoreTokenPair(tVal, bVal);
                        var score = prevRow[diagD] + delta;
                        if (score >= best)
                        {
                            best = score;
                            dir = 1;
                        }
                    }
                }

                currRow[d] = best;
                trace[rowOffset + d] = dir;
            }

            (prevRow, currRow) = (currRow, prevRow);
        }

        // Backtrack from (n, m) if inside band, else best cell on last row.
        var cn = Center(n);
        var curI = n;
        var curJ = m;
        var endD = curJ - (cn - halfBand);
        if (endD < 0 || endD >= bandWidth || prevRow[endD] <= negInf / 2)
        {
            var bestScore = negInf;
            var bestJ = -1;
            for (var d = 0; d < bandWidth; d++)
            {
                var j = cn - halfBand + d;
                if (j >= 0 && j <= m && prevRow[d] > bestScore)
                {
                    bestScore = prevRow[d];
                    bestJ = j;
                }
            }
            if (bestJ < 0)
                return;
            curJ = bestJ;
        }

        while (curI > 0 && curJ > 0)
        {
            var d = curJ - (Center(curI) - halfBand);
            if (d < 0 || d >= bandWidth)
                break;

            var dir = trace[curI * bandWidth + d];
            if (dir == 1)
            {
                var tIdx = tStart + curI - 1;
                var bIdx = bStart + curJ - 1;
                if (ScoreTokenPair(transcript[tIdx].Value, book[bIdx].Value) > 0)
                {
                    bookToTranscript[bIdx] = tIdx;
                }
                curI--;
                curJ--;
            }
            else if (dir == 2)
            {
                curI--;
            }
            else if (dir == 3)
            {
                curJ--;
            }
            else
            {
                break;
            }
        }
    }

    private static int ScoreTokenPair(string a, string b)
    {
        if (string.Equals(a, b, StringComparison.Ordinal))
            return 2;

        // Allow minor ASR inflection/typo differences (edit distance 1 on words >= 4 chars).
        if (a.Length >= 4 && b.Length >= 4 && Math.Abs(a.Length - b.Length) <= 1 && IsEditDistanceOne(a, b))
            return 1;

        return -1;
    }

    private static bool IsEditDistanceOne(string a, string b)
    {
        var i = 0;
        var j = 0;
        var edits = 0;
        while (i < a.Length && j < b.Length)
        {
            if (a[i] == b[j])
            {
                i++;
                j++;
                continue;
            }

            if (++edits > 1)
                return false;

            if (a.Length > b.Length)
                i++;
            else if (b.Length > a.Length)
                j++;
            else
            {
                i++;
                j++;
            }
        }

        if (i < a.Length || j < b.Length)
            edits++;

        return edits <= 1;
    }

    private static List<SyncMapCue> ProjectSentenceCues(
        IReadOnlyList<SyncBookSentence> sentences,
        List<BookTokenRef> bookTokens,
        IReadOnlyList<TimedTranscriptToken> transcriptTokens,
        int[] bookToTranscript)
    {
        var perSentence = new (long StartMs, long EndMs, int Matched, int Total)?[sentences.Count];

        var tokenCursor = 0;
        for (var s = 0; s < sentences.Count; s++)
        {
            var tokenCount = sentences[s].Tokens.Count;
            long minStart = long.MaxValue;
            long maxEnd = long.MinValue;
            var matched = 0;

            for (var k = 0; k < tokenCount; k++)
            {
                var tIdx = bookToTranscript[tokenCursor + k];
                if (tIdx < 0)
                    continue;

                var tok = transcriptTokens[tIdx];
                if (tok.StartMs < minStart) minStart = tok.StartMs;
                if (tok.EndMs > maxEnd) maxEnd = tok.EndMs;
                matched++;
            }

            tokenCursor += tokenCount;

            if (matched > 0)
            {
                var confidence = matched / (double)tokenCount;
                // Accept when confidence meets threshold, or when a 1-2 word sentence matched at least 1 word.
                if (confidence >= MinSentenceConfidence || (tokenCount <= 2 && matched >= 1))
                {
                    perSentence[s] = (minStart, Math.Max(minStart + 50, maxEnd), matched, tokenCount);
                }
            }
        }

        // Interpolate short gaps (1-2 unmatched sentences sandwiched tightly between matched neighbors).
        var lastMatched = -1;
        for (var s = 0; s < sentences.Count; s++)
        {
            if (perSentence[s] is null)
                continue;

            if (lastMatched >= 0)
            {
                var gapCount = s - lastMatched - 1;
                if (gapCount is >= 1 and <= MaxInterpolatedGapSentences)
                {
                    var left = perSentence[lastMatched]!.Value;
                    var right = perSentence[s]!.Value;
                    var gapMs = right.StartMs - left.EndMs;

                    if (gapMs > 100 && gapMs <= MaxInterpolatedGapMs)
                    {
                        var totalChars = 0;
                        for (var g = lastMatched + 1; g < s; g++)
                            totalChars += Math.Max(1, sentences[g].Text.Length);

                        var accChars = 0;
                        for (var g = lastMatched + 1; g < s; g++)
                        {
                            var chars = Math.Max(1, sentences[g].Text.Length);
                            var gStart = left.EndMs + (long)Math.Round(gapMs * (accChars / (double)totalChars));
                            accChars += chars;
                            var gEnd = g == s - 1
                                ? right.StartMs
                                : left.EndMs + (long)Math.Round(gapMs * (accChars / (double)totalChars));

                            if (gEnd > gStart)
                            {
                                perSentence[g] = (gStart, gEnd, 0, sentences[g].Tokens.Count);
                            }
                        }
                    }
                }
            }

            lastMatched = s;
        }

        // Emit cues enforcing strict monotonicity on the audio timeline.
        var cues = new List<SyncMapCue>();
        for (var s = 0; s < sentences.Count; s++)
        {
            if (perSentence[s] is not { } hit)
                continue;

            var startMs = hit.StartMs;
            var endMs = Math.Max(startMs + 50, hit.EndMs);

            if (cues.Count > 0)
            {
                var prev = cues[^1];
                if (endMs <= prev.StartMs)
                    continue; // Out-of-order outlier; drop rather than jump backward.

                if (startMs < prev.EndMs)
                {
                    var overlap = prev.EndMs - startMs;
                    if (overlap <= 600)
                    {
                        var mid = prev.EndMs - overlap / 2;
                        cues[^1] = prev with { EndMs = Math.Max(prev.StartMs + 20, mid) };
                        startMs = cues[^1].EndMs;
                        endMs = Math.Max(startMs + 50, endMs);
                    }
                    else
                    {
                        startMs = prev.EndMs;
                        if (endMs <= startMs)
                            continue;
                    }
                }
            }

            var sent = sentences[s];
            var confidence = hit.Matched == 0
                ? 0.5 // Interpolated short sentence between two matched neighbors
                : Math.Round(Math.Clamp(hit.Matched / (double)Math.Max(1, hit.Total), 0d, 1d), 3);

            var isPdf = string.Equals(sent.ResourceHref, PdfSyncFormat.ResourceHref, StringComparison.Ordinal);
            cues.Add(new SyncMapCue(
                StartMs: startMs,
                EndMs: endMs,
                SpineIndex: sent.SpineIndex,
                ResourceHref: sent.ResourceHref,
                StartOffset: sent.ResourceStartOffset,
                EndOffset: sent.ResourceEndOffset,
                GlobalStartOffset: sent.GlobalStartOffset,
                GlobalEndOffset: sent.GlobalEndOffset,
                Confidence: confidence,
                PageIndex: isPdf ? sent.SpineIndex : null,
                NormalizedOffset: isPdf ? sent.ResourceStartOffset : null,
                AnchorText: isPdf ? sent.AnchorText : null));
        }

        return cues;
    }

    private static List<SyncMapGap> ComputeGaps(
        List<SyncMapCue> cues,
        long totalAudioMs,
        bool isPartial)
    {
        var gaps = new List<SyncMapGap>();
        var reason = isPartial ? "pending" : "unaligned";

        if (cues.Count == 0)
        {
            if (totalAudioMs >= MinReportedGapMs)
                gaps.Add(new SyncMapGap(0, totalAudioMs, reason));
            return gaps;
        }

        if (cues[0].StartMs >= MinReportedGapMs)
            gaps.Add(new SyncMapGap(0, cues[0].StartMs, reason));

        for (var i = 1; i < cues.Count; i++)
        {
            var gapStart = cues[i - 1].EndMs;
            var gapEnd = cues[i].StartMs;
            if (gapEnd - gapStart >= MinReportedGapMs)
                gaps.Add(new SyncMapGap(gapStart, gapEnd, reason));
        }

        if (totalAudioMs - cues[^1].EndMs >= MinReportedGapMs)
            gaps.Add(new SyncMapGap(cues[^1].EndMs, totalAudioMs, reason));

        return gaps;
    }

    private static bool IsMostlyUnspaced(List<BookTokenRef> tokens)
    {
        var sample = Math.Min(tokens.Count, 200);
        if (sample == 0) return false;
        var unspaced = 0;
        for (var i = 0; i < sample; i++)
        {
            if (AlignmentTokens.IsUnspaced(tokens[i].Value))
                unspaced++;
        }
        return unspaced * 2 > sample;
    }

    private static string MakeShingleKey(List<BookTokenRef> tokens, int start, int size) =>
        size == 3
            ? $"{tokens[start].Value}\0{tokens[start + 1].Value}\0{tokens[start + 2].Value}"
            : $"{tokens[start].Value}\0{tokens[start + 1].Value}\0{tokens[start + 2].Value}\0{tokens[start + 3].Value}";

    private static string MakeShingleKey(IReadOnlyList<TimedTranscriptToken> tokens, int start, int size) =>
        size == 3
            ? $"{tokens[start].Value}\0{tokens[start + 1].Value}\0{tokens[start + 2].Value}"
            : $"{tokens[start].Value}\0{tokens[start + 1].Value}\0{tokens[start + 2].Value}\0{tokens[start + 3].Value}";

    private static long ToMs(double seconds) =>
        (long)Math.Round(Math.Max(0d, seconds) * 1000d, MidpointRounding.AwayFromZero);
}
