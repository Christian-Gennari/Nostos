using FluentAssertions;
using Microsoft.Extensions.Logging.Abstractions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Services.Ai;
using Nostos.Backend.Tests.BookText;
using Nostos.Product.Alignment;
using Nostos.Product.BookText;
using Nostos.Product.Services.Ai;
using Xunit;

namespace Nostos.Backend.Tests.Alignment;

public sealed class ReadAlongExtensionsTests
{
    [Theory]
    [InlineData("00:01:02.500", 62_500)]
    [InlineData("01:02.5", 62_500)]
    [InlineData("12.3s", 12_300)]
    [InlineData("1230ms", 1_230)]
    [InlineData("1.5min", 90_000)]
    [InlineData("0.5h", 1_800_000)]
    public void SmilClock_parses_full_clock_and_time_count_values(string value, long expectedMs)
    {
        SmilClock.TryParse(value, out var parsed).Should().BeTrue();
        parsed.Should().Be(expectedMs);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("bogus")]
    [InlineData("12")]
    [InlineData("99:99")]
    [InlineData("-1s")]
    public void SmilClock_rejects_malformed_values(string? value)
    {
        SmilClock.TryParse(value, out _).Should().BeFalse();
    }

    [Fact]
    public async Task Epub_extractor_resolves_media_overlay_text_fragments_and_offsets()
    {
        var extractor = new EpubBookTextExtractor();
        var document = await extractor.ExtractAsync(new MemoryStream(SmilTestEpub.Create()));

        document.MediaOverlays.Should().NotBeNull();
        var overlays = document.MediaOverlays!;
        overlays.Should().HaveCount(3);

        overlays[0].StartMs.Should().Be(1_000);
        overlays[0].EndMs.Should().Be(3_500);
        overlays[0].SpineIndex.Should().Be(0);
        overlays[0].ResourceHref.Should().Be("chapter.xhtml");
        overlays[0].StartOffset.Should().Be(0);
        overlays[0].EndOffset.Should().Be(SmilTestEpub.ChapterOneText.Length);

        var block1Start = SmilTestEpub.ChapterOneText.Length + 1;
        var block1Text = document.Blocks[1].Text;
        overlays[1].StartMs.Should().Be(62_500);
        overlays[1].EndMs.Should().Be(65_000);
        overlays[1].StartOffset.Should().Be(block1Start);
        overlays[1].EndOffset.Should().Be(block1Start + block1Text.Length);

        // Inline <span id="inline">inner words</span> resolves inside its block.
        overlays[2].StartMs.Should().Be(66_000);
        overlays[2].EndMs.Should().Be(70_000);
        overlays[2].StartOffset.Should().Be(block1Start + block1Text.IndexOf("inner words", StringComparison.Ordinal));
        overlays[2].EndOffset.Should().Be(block1Start + block1Text.IndexOf("inner words", StringComparison.Ordinal) + "inner words".Length);
    }

    [Fact]
    public async Task SttSyncMapGenerator_uses_media_overlays_with_zero_stt_or_ai_calls()
    {
        var document = await new EpubBookTextExtractor()
            .ExtractAsync(new MemoryStream(SmilTestEpub.Create()));
        var snapshot = new AlignmentDocumentSnapshot(document, "text-rev", MediaOverlays: document.MediaOverlays);
        var chunkCutter = new RecordingChunkCutter();
        var transcriber = new RecordingTranscriber();
        var usage = new RecordingUsage();
        var generator = new SttSyncMapGenerator(
            chunkCutter,
            transcriber,
            usage,
            NullLogger<SttSyncMapGenerator>.Instance);

        (await generator.CanGenerateLocallyAsync(snapshot)).Should().BeTrue();

        var progress = new List<SyncMapProgressUpdate>();
        await generator.GenerateAsync(
            MakeContext(snapshot),
            (update, _) =>
            {
                progress.Add(update);
                return Task.CompletedTask;
            });

        chunkCutter.Calls.Should().Be(0);
        transcriber.Calls.Should().Be(0);
        usage.SttCalls.Should().Be(0);
        progress.Should().ContainSingle();
        progress[0].TotalChunks.Should().Be(1);
        progress[0].CompletedChunks.Should().Be(1);

        var map = progress[0].Snapshot!;
        map.IsPartial.Should().BeFalse();
        map.Cues.Should().HaveCount(3);
        map.Cues[0].StartMs.Should().Be(1_000);
        map.Cues[0].EndMs.Should().Be(3_500);
        map.Cues[0].ResourceHref.Should().Be("chapter.xhtml");
        map.Cues[1].StartMs.Should().Be(62_500);
        map.Cues[1].EndMs.Should().Be(65_000);
        map.Cues[2].StartMs.Should().Be(66_000);
        map.Cues[2].EndMs.Should().Be(70_000);
        map.Cues.Should().OnlyContain(cue => cue.Confidence >= 0.99);
        map.Cues.Select(cue => cue.GlobalStartOffset).Should().BeInAscendingOrder();
        map.CoverageRatio.Should().BeGreaterThan(0);
    }

    [Theory]
    [InlineData("absent")]
    [InlineData("malformed-clock")]
    [InlineData("broken-xml")]
    public async Task Malformed_or_missing_media_overlays_fall_back_to_stt_path(string scenario)
    {
        var smil = scenario switch
        {
            "malformed-clock" => SmilTestEpub.MalformedClockSmil,
            "broken-xml" => SmilTestEpub.BrokenXmlSmil,
            _ => SmilTestEpub.ValidSmil,
        };
        var document = await new EpubBookTextExtractor()
            .ExtractAsync(new MemoryStream(SmilTestEpub.Create(
                smil: smil,
                includeOverlayReference: scenario != "absent")));
        document.MediaOverlays.Should().BeNull();

        var snapshot = new AlignmentDocumentSnapshot(document, "text-rev", MediaOverlays: document.MediaOverlays);
        var chunkCutter = new RecordingChunkCutter();
        var transcriber = new RecordingTranscriber();
        var generator = new SttSyncMapGenerator(
            chunkCutter,
            transcriber,
            NoOpAiUsageAccountingService.Instance,
            NullLogger<SttSyncMapGenerator>.Instance);

        (await generator.CanGenerateLocallyAsync(snapshot)).Should().BeFalse();

        // Reaching the STT path proves the clean fallback (the recording
        // cutter throws a known sentinel instead of touching ffmpeg).
        var act = () => generator.GenerateAsync(
            MakeContext(snapshot),
            (_, _) => Task.CompletedTask);
        await act.Should().ThrowAsync<InvalidOperationException>()
            .WithMessage("STT fallback path reached.");
        chunkCutter.Calls.Should().Be(1);
    }

    [Fact]
    public async Task Pdf_document_segments_pages_and_anchors_sync_cues_with_page_offset_and_text()
    {
        var fixture = BookTextFixtureFactory.CreatePdf();
        var document = await new PdfBookTextExtractor()
            .ExtractAsync(new MemoryStream(fixture.Bytes));

        var sentences = SyncSentenceSegmenter.Segment(document);
        sentences.Should().NotBeEmpty();
        sentences.Should().OnlyContain(sentence =>
            sentence.ResourceHref == PdfSyncFormat.ResourceHref &&
            !string.IsNullOrWhiteSpace(sentence.AnchorText));

        var pageZero = sentences.First(sentence => sentence.SpineIndex == 0);
        pageZero.AnchorText.Should().NotBeNullOrWhiteSpace();

        // Feed the page-zero sentence words back as timed transcript tokens.
        var tokens = new List<TimedTranscriptToken>();
        long ms = 1_000;
        foreach (var word in pageZero.Tokens)
        {
            tokens.Add(new TimedTranscriptToken(word.Value, ms, ms + 350));
            ms += 400;
        }

        var map = SyncMapAligner.Align(
            Guid.NewGuid(),
            Guid.NewGuid(),
            "pdf-text-rev",
            "audio-rev",
            SyncMapSchema.CurrentGeneratorVersion,
            totalAudioSeconds: 30,
            isPartial: false,
            sentences: sentences,
            transcriptTokens: tokens);

        map.Cues.Should().NotBeEmpty();
        var cue = map.Cues.First();
        cue.PageIndex.Should().Be(0);
        cue.SpineIndex.Should().Be(0);
        cue.NormalizedOffset.Should().Be(cue.StartOffset);
        cue.ResourceHref.Should().Be(PdfSyncFormat.ResourceHref);
        cue.AnchorText.Should().Be(pageZero.AnchorText);
        cue.StartOffset.Should().BeGreaterThanOrEqualTo(pageZero.ResourceStartOffset);
        cue.EndOffset.Should().BeLessThanOrEqualTo(pageZero.ResourceEndOffset);

        SyncMapAligner.LookupByAudioMs(map, cue.StartMs + 100)!.PageIndex.Should().Be(0);
        SyncMapAligner.LookupByGlobalTextOffset(map, cue.GlobalStartOffset + 1)
            .Should().BeApproximately(cue.StartMs / 1000d, 0.01);
    }

    [Fact]
    public async Task SttSyncMapGenerator_emits_pdf_cues_across_pages_from_the_text_layer_tokens()
    {
        var fixture = BookTextFixtureFactory.CreatePdf();
        var document = await new PdfBookTextExtractor()
            .ExtractAsync(new MemoryStream(fixture.Bytes));
        var sentences = SyncSentenceSegmenter.Segment(document);

        var words = sentences
            .SelectMany(sentence => sentence.Tokens)
            .Select(token => token.Value)
            .ToList();
        var timedWords = new List<SttWord>();
        double cursor = 0;
        foreach (var word in words)
        {
            timedWords.Add(new SttWord(word, cursor, cursor + 0.25));
            cursor += 0.4;
        }

        var transcriber = new RecordingTranscriber(new SttResult(
            string.Join(' ', words),
            "en",
            cursor,
            Words: timedWords));
        var chunkCutter = new RecordingChunkCutter(returnClip: true);
        var generator = new SttSyncMapGenerator(
            chunkCutter,
            transcriber,
            NoOpAiUsageAccountingService.Instance,
            NullLogger<SttSyncMapGenerator>.Instance);

        SyncMapProgressUpdate? final = null;
        await generator.GenerateAsync(
            MakeContext(new AlignmentDocumentSnapshot(document, "pdf-text-rev")),
            (update, _) =>
            {
                if (update.Snapshot is not null) final = update;
                return Task.CompletedTask;
            });

        final.Should().NotBeNull();
        final!.Snapshot!.Cues.Should().NotBeEmpty();
        final.Snapshot.Cues.Should().OnlyContain(cue =>
            cue.PageIndex != null &&
            cue.ResourceHref == PdfSyncFormat.ResourceHref &&
            cue.NormalizedOffset == cue.StartOffset &&
            !string.IsNullOrWhiteSpace(cue.AnchorText));
        final.Snapshot.Cues.Select(cue => cue.PageIndex!.Value).Distinct()
            .Should().BeInAscendingOrder()
            .And.Contain(page => page >= 0);
    }

    private static SyncMapGenerationContext MakeContext(AlignmentDocumentSnapshot snapshot)
    {
        var text = new EBookModel { Title = "Book" };
        text.FileDetails.FileName = snapshot.Document.Format == BookTextSourceFormat.Pdf ? "book.pdf" : "book.epub";
        text.FileDetails.HasFile = true;
        var audio = new AudioBookModel { Title = "Audiobook", Duration = "0:01:10" };
        audio.FileDetails.FileName = "book.m4b";
        audio.FileDetails.HasFile = true;
        return new SyncMapGenerationContext(
            TextBook: text,
            AudioBook: audio,
            TextSnapshot: snapshot,
            TextRevision: snapshot.Revision ?? "text-rev",
            AudioRevision: "audio-rev",
            TotalAudioSeconds: 70,
            PriorityAudioSeconds: null,
            PrioritySpineIndex: null);
    }

    private sealed class RecordingChunkCutter(bool returnClip = false) : ISyncAudioChunkCutter
    {
        public int Calls { get; private set; }

        public Task<AudioClip> CutRangeAsync(
            AudioBookModel book,
            double startSeconds,
            double durationSeconds,
            CancellationToken ct = default)
        {
            Calls++;
            if (!returnClip)
                throw new InvalidOperationException("STT fallback path reached.");
            return Task.FromResult(new AudioClip(new MemoryStream(new byte[64]), durationSeconds));
        }
    }

    private sealed class RecordingTranscriber(SttResult? result = null) : IAlignmentTranscriber
    {
        public int Calls { get; private set; }

        public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(true);

        public Task<SttResult> TranscribeAsync(
            Stream audio,
            string fileName,
            string? contentType,
            string? languageHint,
            CancellationToken ct = default)
        {
            Calls++;
            return Task.FromResult(result ?? new SttResult(string.Empty, "en", 0));
        }

        public Task<SttResult> TranscribeWithTimestampsAsync(
            Stream audio,
            string fileName,
            string? contentType,
            string? languageHint,
            CancellationToken ct = default) =>
            TranscribeAsync(audio, fileName, contentType, languageHint, ct);
    }

    private sealed class RecordingUsage : IAiUsageAccountingService
    {
        public int SttCalls { get; private set; }

        public Task<AiUsageLease?> BeginLlmTurnAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<AiUsageLease?>(null);

        public Task CompleteLlmTurnAsync(
            AiUsageLease? lease,
            LlmProviderUsage usage,
            CancellationToken cancellationToken = default) => Task.CompletedTask;

        public Task<AiUsageLease?> BeginSttAsync(CancellationToken cancellationToken = default)
        {
            SttCalls++;
            return Task.FromResult<AiUsageLease?>(null);
        }

        public Task CompleteSttAsync(
            AiUsageLease? lease,
            TranscriptionUsage usage,
            CancellationToken cancellationToken = default) => Task.CompletedTask;
    }
}
