using FluentAssertions;
using Nostos.Backend.Services.Ai;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Xunit;

namespace Nostos.Backend.Tests.Alignment;

public sealed class SyncMapAlignerTests
{
    [Fact]
    public void Sentence_segmenter_preserves_exact_normalized_offsets_and_respects_abbreviations()
    {
        var block1Text = "Dr. Watson walked into 221B Baker St. at 3.14 p.m. He saw Mr. Holmes smiling! \"Ready?\" he asked.";
        var block2Text = "The fog thickened outside. Nothing stirred in the street.";

        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                MakeEpubBlock(0, 0, "ch1.xhtml", 0, block1Text),
                MakeEpubBlock(1, 0, "ch1.xhtml", block1Text.Length + 1, block2Text),
            ]);

        var sentences = SyncSentenceSegmenter.Segment(doc);

        sentences.Should().HaveCount(5);
        sentences[0].Text.Should().Be("Dr. Watson walked into 221B Baker St. at 3.14 p.m.");
        sentences[0].ResourceStartOffset.Should().Be(0);
        sentences[0].ResourceEndOffset.Should().Be(sentences[0].Text.Length);

        sentences[1].Text.Should().Be("He saw Mr. Holmes smiling!");
        block1Text.Substring(sentences[1].ResourceStartOffset, sentences[1].ResourceEndOffset - sentences[1].ResourceStartOffset)
            .Should().Be("He saw Mr. Holmes smiling!");

        sentences[2].Text.Should().Be("\"Ready?\" he asked.");

        sentences[3].Text.Should().Be("The fog thickened outside.");
        sentences[3].ResourceStartOffset.Should().Be(block1Text.Length + 1);
        sentences[4].Text.Should().Be("Nothing stirred in the street.");
    }

    [Fact]
    public void Sentence_segmenter_excludes_ruby_reading_aids_from_tokens_while_keeping_offsets()
    {
        var text = "東京とうきょうへ行く。静かな朝だった。";
        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [MakeEpubBlock(0, 0, "jp.xhtml", 0, text)]);

        var aids = new Dictionary<int, IReadOnlyList<BookTextRange>>
        {
            [0] = [new BookTextRange(2, 5)], // "とうきょう"
        };

        var sentences = SyncSentenceSegmenter.Segment(doc, aids);

        sentences.Should().HaveCount(2);
        sentences[0].ResourceStartOffset.Should().Be(0);
        sentences[0].Tokens.Select(t => t.Value).Should().Equal("东", "京", "へ", "行", "く");
    }

    [Fact]
    public void ExtractTimedTokens_prefers_word_timestamps_and_deduplicates_chunk_overlap()
    {
        var chunk1 = new SyncTranscriptChunk(
            ChunkStartSeconds: 0,
            ChunkDurationSeconds: 12,
            OwnedStartSeconds: 0,
            OwnedEndSeconds: 10,
            Transcript: new SttResult(
                "one two three four",
                "en",
                12,
                Words:
                [
                    new SttWord("one", 1.0, 2.0),
                    new SttWord("two", 4.0, 5.0),
                    new SttWord("three", 9.0, 9.6),
                    new SttWord("four", 10.4, 11.2), // midpoint 10.8 >= ownedEnd 10 -> dropped from chunk1
                ]));

        var chunk2 = new SyncTranscriptChunk(
            ChunkStartSeconds: 8,
            ChunkDurationSeconds: 12,
            OwnedStartSeconds: 10,
            OwnedEndSeconds: 20,
            Transcript: new SttResult(
                "three four five",
                "en",
                12,
                Words:
                [
                    new SttWord("three", 1.0, 1.6), // global 9.0..9.6 -> midpoint < 10 -> dropped from chunk2
                    new SttWord("four", 2.4, 3.2),  // global 10.4..11.2 -> kept!
                    new SttWord("five", 5.0, 6.0),  // global 13.0..14.0 -> kept!
                ]));

        var tokens = SyncMapAligner.ExtractTimedTokens([chunk2, chunk1]);

        tokens.Select(t => t.Value).Should().Equal("one", "two", "three", "four", "five");
        tokens.Select(t => t.StartMs).Should().BeInAscendingOrder();
    }

    [Fact]
    public void ExtractTimedTokens_falls_back_to_segments_when_words_are_absent()
    {
        var chunk = new SyncTranscriptChunk(
            ChunkStartSeconds: 10,
            ChunkDurationSeconds: 10,
            OwnedStartSeconds: 10,
            OwnedEndSeconds: 20,
            Transcript: new SttResult(
                "hello world again",
                "en",
                10,
                Segments: [new SttSegment(1.0, 4.0, "hello world again")],
                Words: null));

        var tokens = SyncMapAligner.ExtractTimedTokens([chunk]);

        tokens.Select(t => t.Value).Should().Equal("hello", "world", "again");
        tokens[0].StartMs.Should().Be(11_000);
        tokens[^1].EndMs.Should().Be(14_000);
    }

    [Fact]
    public void Align_produces_monotonic_cues_skips_narrator_intro_and_handles_asr_typos()
    {
        var text1 = "Call me Ishmael. Some years ago, never mind how long precisely, having little or no money in my purse, I thought I would sail about a little.";
        var text2 = "It is a way I have of driving off the spleen and regulating the circulation. Whenever I find myself growing grim about the mouth, I go to sea.";

        var doc = new BookTextExtractedDocument(
            BookTextSourceFormat.Epub,
            [
                MakeEpubBlock(0, 0, "ch1.xhtml", 0, text1),
                MakeEpubBlock(1, 0, "ch1.xhtml", text1.Length + 1, text2),
            ]);

        var sentences = SyncSentenceSegmenter.Segment(doc);

        // Narrator intro (0..5s) + body with minor ASR typos ("Ishmail", "splean")
        var spoken = new[]
        {
            "This", "is", "an", "unabridged", "recording", "of", "Moby", "Dick",
            "Call", "me", "Ishmail",
            "Some", "years", "ago", "never", "mind", "how", "long", "precisely",
            "having", "little", "or", "no", "money", "in", "my", "purse",
            "I", "thought", "I", "would", "sail", "about", "a", "little",
            "It", "is", "a", "way", "I", "have", "of", "driving", "off", "the", "splean",
            "and", "regulating", "the", "circulation",
            "Whenever", "I", "find", "myself", "growing", "grim", "about", "the", "mouth",
            "I", "go", "to", "sea",
        };

        var timed = new List<TimedTranscriptToken>();
        for (var i = 0; i < spoken.Length; i++)
        {
            var startMs = i * 500L;
            var parts = AlignmentTokens.Split(spoken[i]);
            foreach (var p in parts)
                timed.Add(new TimedTranscriptToken(p.Value, startMs, startMs + 450));
        }

        var map = SyncMapAligner.Align(
            Guid.NewGuid(),
            Guid.NewGuid(),
            "text-rev",
            "audio-rev",
            SyncMapSchema.CurrentGeneratorVersion,
            totalAudioSeconds: spoken.Length * 0.5,
            isPartial: false,
            sentences: sentences,
            transcriptTokens: timed);

        map.Cues.Should().HaveCount(4);
        map.CoverageRatio.Should().BeGreaterThan(0.7);
        map.Gaps.Should().Contain(g => g.StartMs == 0 && g.EndMs >= 3000 && g.Reason == "unaligned");

        // Strict monotonicity
        for (var i = 1; i < map.Cues.Count; i++)
        {
            map.Cues[i].StartMs.Should().BeGreaterThanOrEqualTo(map.Cues[i - 1].EndMs);
            map.Cues[i].GlobalStartOffset.Should().BeGreaterThan(map.Cues[i - 1].GlobalStartOffset);
        }

        // First cue starts at "Call me Ishmael." (around 4000ms after the 8-word intro)
        map.Cues[0].StartMs.Should().BeInRange(3500, 4500);
        map.Cues[0].StartOffset.Should().Be(0);

        // Fast binary-search lookups work in both directions
        var foundCue = SyncMapAligner.LookupByAudioMs(map, map.Cues[2].StartMs + 200);
        foundCue.Should().Be(map.Cues[2]);

        var foundAudioSec = SyncMapAligner.LookupByGlobalTextOffset(map, map.Cues[3].GlobalStartOffset + 5);
        foundAudioSec.Should().BeApproximately(map.Cues[3].StartMs / 1000d, 0.01);
    }

    [Fact]
    public void BuildChunkPlan_orders_chunks_forward_biased_around_priority_position()
    {
        // 10 minutes = 5 chunks of 120s: [0..120], [120..240], [240..360], [360..480], [480..600]
        var plan = SttSyncMapGenerator.BuildChunkPlan(
            totalDurationSeconds: 600,
            priorityAudioSeconds: 260, // falls inside chunk index 2 ([240..360])
            chunkSeconds: 120,
            overlapSeconds: 5);

        plan.Select(c => c.Index).Should().Equal(2, 3, 4, 1, 0);
        plan[0].OwnedStart.Should().Be(240);
        plan[0].OwnedEnd.Should().Be(360);
        plan[0].ExtractStart.Should().Be(235);
        plan[0].ExtractDuration.Should().Be(130);
    }

    private static BookTextArtifactBlock MakeEpubBlock(
        int order,
        int spineIndex,
        string href,
        int resourceStart,
        string text) =>
        new(
            Order: order,
            Text: text,
            HeadingPath: [],
            SourceSegments:
            [
                new BookTextSourceSegment(
                    TextStart: 0,
                    TextLength: text.Length,
                    Locator: new EpubBookTextSourceLocator(
                        SpineIndex: spineIndex,
                        ResourceHref: href,
                        Cfi: null,
                        StartTextOffset: resourceStart,
                        EndTextOffset: resourceStart + text.Length)),
            ]);
}
