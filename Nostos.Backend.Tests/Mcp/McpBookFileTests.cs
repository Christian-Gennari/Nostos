using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;
using Nostos.Backend.Data;
using Nostos.Backend.Integrations.Mcp;
using Nostos.Backend.Services;
using Nostos.Backend.Services.BookUpload;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Mcp;

/// <summary>
/// Uploading a book's file over MCP (issue #1973): base64 pieces stage locally
/// until the file is complete, then the app's own BookUploadService publishes
/// it, so the book and its stored file behave exactly as an app upload.
/// </summary>
public sealed class McpBookFileTests : IAsyncLifetime
{
    private readonly McpEndpointFactory _factory = new();
    private HttpClient _http = null!;
    private McpClient _mcp = null!;

    public async Task InitializeAsync()
    {
        _http = _factory.CreateClient();
        (await _http.GetAsync("/health/live")).EnsureSuccessStatusCode();
        _mcp = await ConnectAsync(McpEndpointFactory.Token);
    }

    public async Task DisposeAsync()
    {
        await _mcp.DisposeAsync();
        _http.Dispose();
        await _factory.DisposeAsync();
    }

    [Fact]
    public async Task An_ebook_added_over_mcp_receives_its_file_in_one_call_and_a_resend_changes_nothing()
    {
        var added = await CallAsync("add_book", new()
        {
            ["title"] = "MCP One Call",
            ["author"] = "Test Author",
            ["type"] = "ebook",
        });
        var bookId = added.GetProperty("book").GetProperty("id").GetGuid();
        var bytes = ValidEpub("One call chapter");

        var result = await UploadPieceAsync(bookId, "one-call.epub", Convert.ToBase64String(bytes));

        result.GetProperty("status").GetString().Should().Be("attached");
        result.GetProperty("bookId").GetGuid().Should().Be(bookId);
        result.GetProperty("title").GetString().Should().Be("MCP One Call");
        result.GetProperty("url").GetString().Should().EndWith($"/library/{bookId:D}");
        result.GetProperty("fileName").GetString().Should().Be("one-call.epub");
        result.GetProperty("receivedBytes").GetInt64().Should().Be(bytes.Length);
        result.GetProperty("totalBytes").GetInt64().Should().Be(bytes.Length);
        result.TryGetProperty("nextOffset", out _).Should().BeFalse();
        result.GetProperty("replacedFile").GetBoolean().Should().BeFalse();
        result.GetProperty("message").GetString().Should().Contain("attached");

        var book = await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}");
        book!.HasFile.Should().BeTrue();
        book.FileName.Should().Be("book.epub");
        (await DownloadFileAsync(bookId)).Should().Equal(bytes);
        await using (var db = await Contexts().CreateDbContextAsync())
            (await db.Books.CountAsync()).Should().Be(1);

        // A resend of the one-call upload finds the bytes already stored and
        // answers attached without uploading again.
        var resend = await UploadPieceAsync(bookId, "one-call.epub", Convert.ToBase64String(bytes));
        resend.GetProperty("status").GetString().Should().Be("attached");
        resend.GetProperty("message").GetString().Should().Contain("already attached");
        resend.GetProperty("replacedFile").GetBoolean().Should().BeFalse();
        (await DownloadFileAsync(bookId)).Should().Equal(bytes);
        await using (var db = await Contexts().CreateDbContextAsync())
            (await db.Books.CountAsync()).Should().Be(1);

        Directory.Exists(StagingDirectory(bookId)).Should().BeFalse("a finished upload leaves no staging");
        Directory.EnumerateFiles(_factory.StagingRoot, "file.part", SearchOption.AllDirectories)
            .Should().BeEmpty();
    }

    [Fact]
    public async Task Pieces_can_be_sent_resend_and_are_refused_with_the_next_offset_when_out_of_step()
    {
        var bookId = await AddBookAsync("Many pieces", "ebook");
        var bytes = ValidEpub("Piece by piece");
        var cut1 = bytes.Length / 3;
        var cut2 = cut1 * 2;
        cut1.Should().BeGreaterThan(1);
        var piece1 = bytes.AsSpan(0, cut1).ToArray();
        var piece2 = bytes.AsSpan(cut1, cut2 - cut1).ToArray();
        var piece3 = bytes.AsSpan(cut2, bytes.Length - cut2).ToArray();

        // No staging yet: the first piece must start at offset 0.
        var noStaging = await UploadErrorAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece1), offset: 10, totalBytes: bytes.Length);
        noStaging.Should().Contain("Nostos has 0 bytes").And.Contain("Send from offset 0");

        var first = await UploadPieceAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece1), offset: 0, totalBytes: bytes.Length);
        first.GetProperty("status").GetString().Should().Be("receiving");
        first.GetProperty("receivedBytes").GetInt64().Should().Be(cut1);
        first.GetProperty("totalBytes").GetInt64().Should().Be(bytes.Length);
        first.GetProperty("nextOffset").GetInt64().Should().Be(cut1);

        var second = await UploadPieceAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece2), offset: cut1, totalBytes: bytes.Length);
        second.GetProperty("status").GetString().Should().Be("receiving");
        second.GetProperty("receivedBytes").GetInt64().Should().Be(cut2);
        second.GetProperty("nextOffset").GetInt64().Should().Be(cut2);

        // Resending the first piece at offset 0, or a later piece at its own
        // offset, changes nothing and names the same next offset.
        var resentFirst = await UploadPieceAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece1), offset: 0, totalBytes: bytes.Length);
        resentFirst.GetProperty("status").GetString().Should().Be("receiving");
        resentFirst.GetProperty("receivedBytes").GetInt64().Should().Be(cut2);
        resentFirst.GetProperty("nextOffset").GetInt64().Should().Be(cut2);

        var resentSecond = await UploadPieceAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece2), offset: cut1, totalBytes: bytes.Length);
        resentSecond.GetProperty("receivedBytes").GetInt64().Should().Be(cut2);
        resentSecond.GetProperty("nextOffset").GetInt64().Should().Be(cut2);

        // Different bytes in an already staged range.
        var mutated = (byte[])piece2.Clone();
        mutated[0] ^= 0xFF;
        var wrongBytes = await UploadErrorAsync(
            bookId, "pieces.epub", Convert.ToBase64String(mutated), offset: cut1, totalBytes: bytes.Length);
        wrongBytes.Should().Contain($"send from offset {cut2}, or from 0 to start over");

        // A range that runs past what Nostos has.
        var pastReceived = bytes.AsSpan(cut2 - 1, 2).ToArray();
        var pastError = await UploadErrorAsync(
            bookId, "pieces.epub", Convert.ToBase64String(pastReceived), offset: cut2 - 1, totalBytes: bytes.Length);
        pastError.Should().Contain($"send from offset {cut2}, or from 0 to start over");

        // An offset ahead of what Nostos has.
        var aheadError = await UploadErrorAsync(
            bookId,
            "pieces.epub",
            Convert.ToBase64String(bytes.AsSpan(cut2 + 1, 1).ToArray()),
            offset: cut2 + 1,
            totalBytes: bytes.Length);
        aheadError.Should().Contain($"Nostos has {cut2} of {bytes.Length} bytes");
        aheadError.Should().Contain($"Send from offset {cut2}.");

        // Another name or total size cannot continue this staging.
        var wrongName = await UploadErrorAsync(
            bookId, "other.epub", Convert.ToBase64String(piece2), offset: cut1, totalBytes: bytes.Length);
        wrongName.Should().Contain("Start again from offset 0");
        var wrongTotal = await UploadErrorAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece2), offset: cut1, totalBytes: bytes.Length + 1);
        wrongTotal.Should().Contain("Start again from offset 0");

        // A piece that would run past totalBytes stages nothing.
        var tooLong = new byte[bytes.Length - cut2 + 1];
        var pastEnd = await UploadErrorAsync(
            bookId, "pieces.epub", Convert.ToBase64String(tooLong), offset: cut2, totalBytes: bytes.Length);
        pastEnd.Should().Contain("runs past the end");

        var done = await UploadPieceAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece3), offset: cut2, totalBytes: bytes.Length);
        done.GetProperty("status").GetString().Should().Be("attached");
        done.GetProperty("receivedBytes").GetInt64().Should().Be(bytes.Length);
        done.GetProperty("totalBytes").GetInt64().Should().Be(bytes.Length);
        done.GetProperty("replacedFile").GetBoolean().Should().BeFalse();
        done.TryGetProperty("nextOffset", out _).Should().BeFalse();
        (await DownloadFileAsync(bookId)).Should().Equal(bytes);

        // The last piece of a multi-piece upload resent after success is the
        // normal existing-file refusal.
        var lastAgain = await UploadErrorAsync(
            bookId, "pieces.epub", Convert.ToBase64String(piece3), offset: cut2, totalBytes: bytes.Length);
        lastAgain.Should().Contain("already has a file").And.Contain("replace: true");
    }

    [Fact]
    public async Task A_pdf_and_an_audiobook_file_are_attached_and_read_back_byte_for_byte()
    {
        var pdfBook = await AddBookAsync("PDF file", "ebook");
        var pdfBytes = Encoding.ASCII.GetBytes("%PDF-1.4\n%%EOF");
        var pdfBase64 = Convert.ToBase64String(pdfBytes);
        var wrapped = pdfBase64[..10] + "\n  " + pdfBase64[10..] + "\r\n";
        var pdf = await UploadPieceAsync(pdfBook, "paper.pdf", wrapped);
        pdf.GetProperty("status").GetString().Should().Be("attached");
        (await _http.GetFromJsonAsync<BookDto>($"/api/books/{pdfBook}"))!.FileName.Should().Be("book.pdf");
        (await DownloadFileAsync(pdfBook)).Should().Equal(pdfBytes);

        var audioBook = await AddBookAsync("Audio file", "audiobook");
        var audioBytes = SilentMp3(frames: 40);
        var audio = await UploadPieceAsync(audioBook, "voice.mp3", Convert.ToBase64String(audioBytes));
        audio.GetProperty("status").GetString().Should().Be("attached");
        var shown = await _http.GetFromJsonAsync<BookDto>($"/api/books/{audioBook}");
        shown!.Type.Should().Be("audiobook");
        shown.HasFile.Should().BeTrue();
        shown.FileName.Should().Be("book.mp3");
        (await DownloadFileAsync(audioBook)).Should().Equal(audioBytes);
    }

    [Fact]
    public async Task A_second_file_is_refused_until_replace_is_asked_for_and_keeps_the_old_bytes_until_then()
    {
        var bookId = await AddBookAsync("Replace with care", "ebook");
        var oldBytes = ValidEpub("Old chapter");
        var newBytes = Encoding.ASCII.GetBytes("%PDF-1.4\n%%EOF");
        (await UploadPieceAsync(bookId, "old.epub", Convert.ToBase64String(oldBytes)))
            .GetProperty("status").GetString().Should().Be("attached");

        var refused = await UploadErrorAsync(bookId, "new.pdf", Convert.ToBase64String(newBytes));
        refused.Should().Contain("already has a file").And.Contain("existing file was kept").And.Contain("replace: true");

        var before = await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}");
        before!.FileName.Should().Be("book.epub");
        (await DownloadFileAsync(bookId)).Should().Equal(oldBytes);

        var replaced = await UploadPieceAsync(
            bookId, "new.pdf", Convert.ToBase64String(newBytes), replace: true);
        replaced.GetProperty("status").GetString().Should().Be("attached");
        replaced.GetProperty("replacedFile").GetBoolean().Should().BeTrue();
        replaced.GetProperty("message").GetString().Should().Contain("replaced");

        var after = await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}");
        after!.FileName.Should().Be("book.pdf");
        (await DownloadFileAsync(bookId)).Should().Equal(newBytes);
    }

    [Fact]
    public async Task A_paper_book_refuses_a_file_and_no_file_is_stored()
    {
        var bookId = await AddBookAsync("Paper only", "physical");
        var error = await UploadErrorAsync(
            bookId, "paper.epub", Convert.ToBase64String(ValidEpub("Paper")));
        error.Should().Contain("This is a paper book, so it cannot hold a file. Add an ebook or audiobook entry for it.");
        (await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}"))!.HasFile.Should().BeFalse();
        Directory.Exists(StagingDirectory(bookId)).Should().BeFalse();
    }

    [Fact]
    public async Task A_read_only_connection_does_not_see_the_tool_and_is_refused()
    {
        var bookId = await AddBookAsync("Read only upload", "ebook");
        await using var reader = await ConnectAsync(McpEndpointFactory.ReadOnlyToken);

        (await reader.ListToolsAsync()).Select(tool => tool.Name).Should().NotContain("upload_book_file");

        var result = await UploadPieceCallAsync(
            reader, bookId, "readonly.epub", Convert.ToBase64String(ValidEpub("Read only")));
        result.IsError.Should().BeTrue();
        Text(result).Should().Be(McpScopes.ReadOnlyRefusal);
        (await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}"))!.HasFile.Should().BeFalse();
    }

    [Fact]
    public async Task An_unsupported_name_bad_base64_a_large_piece_and_a_large_total_are_refused_before_staging()
    {
        var bookId = await AddBookAsync("Refused bytes", "ebook");

        var extension = await UploadErrorAsync(
            bookId, "program.exe", Convert.ToBase64String(Encoding.ASCII.GetBytes("MZ fake executable")));
        extension.Should().Contain("cannot be uploaded as a book");

        var separator = await UploadErrorAsync(
            bookId, "../escape.epub", Convert.ToBase64String(ValidEpub("Escape")));
        separator.Should().Contain("file name is not valid");

        var notBase64 = await UploadErrorAsync(bookId, "book.epub", "this is not base64 !!!");
        notBase64.Should().Contain("not valid base64");

        var empty = await UploadErrorAsync(bookId, "book.epub", string.Empty);
        empty.Should().Contain("empty");

        var maxBase64Chars = ((McpBookFileStaging.MaxPieceBytes + 2) / 3) * 4;
        var overPiece = await UploadErrorAsync(
            bookId, "big.epub", new string('A', maxBase64Chars + 4), totalBytes: 1000);
        overPiece.Should().Contain("larger than 4 MiB");

        // One byte over has the same base64 length as the largest piece.
        var oneOver = await UploadErrorAsync(
            bookId, "big.epub", Convert.ToBase64String(new byte[McpBookFileStaging.MaxPieceBytes + 1]));
        oneOver.Should().Contain("larger than 4 MiB");

        var overTotal = await UploadErrorAsync(
            bookId,
            "big.epub",
            Convert.ToBase64String([1, 2, 3]),
            totalBytes: McpBookFileStaging.MaxFileBytes + 1);
        overTotal.Should().Contain("totalBytes").And.Contain("512");

        (await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}"))!.HasFile.Should().BeFalse();
        Directory.Exists(StagingDirectory(bookId)).Should().BeFalse();
    }

    [Fact]
    public async Task Bytes_that_are_not_an_epub_leave_the_book_empty_and_a_replacement_keeps_the_old_file()
    {
        var bad = Encoding.UTF8.GetBytes("this is not a zip file");

        var emptyBook = await AddBookAsync("Not an EPUB", "ebook");
        var error = await UploadErrorAsync(emptyBook, "bad.epub", Convert.ToBase64String(bad));
        error.Should().Contain("not a valid EPUB");
        (await _http.GetFromJsonAsync<BookDto>($"/api/books/{emptyBook}"))!.HasFile.Should().BeFalse();
        Directory.Exists(StagingDirectory(emptyBook)).Should().BeFalse("an invalid file discards its staging");

        var filledBook = await AddBookAsync("Replace invalid", "ebook");
        var oldBytes = ValidEpub("Old chapter");
        (await UploadPieceAsync(filledBook, "old.epub", Convert.ToBase64String(oldBytes)))
            .GetProperty("status").GetString().Should().Be("attached");

        var replaceError = await UploadErrorAsync(
            filledBook, "bad.epub", Convert.ToBase64String(bad), replace: true);
        replaceError.Should().Contain("not a valid EPUB");

        var after = await _http.GetFromJsonAsync<BookDto>($"/api/books/{filledBook}");
        after!.HasFile.Should().BeTrue();
        after.FileName.Should().Be("book.epub");
        (await DownloadFileAsync(filledBook)).Should().Equal(oldBytes);
        Directory.Exists(StagingDirectory(filledBook)).Should().BeFalse();
    }

    [Fact]
    public async Task An_app_upload_in_progress_refuses_the_mcp_upload_and_survives()
    {
        var bookId = await AddBookAsync("App upload first", "ebook");
        var appBytes = Encoding.ASCII.GetBytes("app upload bytes");
        var appSha = Convert.ToHexStringLower(SHA256.HashData(appBytes));
        using var created = await _http.PostAsJsonAsync(
            $"/api/books/{bookId}/file/uploads",
            new
            {
                totalBytes = appBytes.Length,
                fileName = "app.txt",
                contentType = "text/plain",
                sha256 = appSha,
            });
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var session = await created.Content.ReadFromJsonAsync<JsonElement>();
        var sessionId = session.GetProperty("sessionId").GetGuid();

        var refused = await UploadErrorAsync(
            bookId, "mcp.epub", Convert.ToBase64String(ValidEpub("MCP file")));
        refused.Should().Contain("An upload for this book is already in progress in Nostos. Finish or cancel it there first.");

        var current = await _http.GetFromJsonAsync<JsonElement>($"/api/books/{bookId}/file/uploads");
        current.GetProperty("sessionId").GetGuid().Should().Be(sessionId);
        current.GetProperty("state").GetString().Should().Be("Created");
        current.GetProperty("receivedParts").GetArrayLength().Should().Be(0);
        (await _http.GetFromJsonAsync<BookDto>($"/api/books/{bookId}"))!.HasFile.Should().BeFalse();
    }

    [Fact]
    public async Task Idle_staging_is_swept_when_another_upload_starts_and_fresh_staging_stays()
    {
        var oldBook = await AddBookAsync("Idle old", "ebook");
        var oldBytes = ValidEpub("Idle old chapter");
        var oldCut = oldBytes.Length / 2;
        var oldFirst = await UploadPieceAsync(
            oldBook,
            "idle.epub",
            Convert.ToBase64String(oldBytes, 0, oldCut),
            offset: 0,
            totalBytes: oldBytes.Length);
        oldFirst.GetProperty("status").GetString().Should().Be("receiving");

        var oldDirectory = StagingDirectory(oldBook);
        var oldPart = Path.Combine(oldDirectory, "file.part");
        File.Exists(oldPart).Should().BeTrue();
        File.SetLastWriteTimeUtc(
            oldPart,
            DateTime.UtcNow - McpBookFileStaging.IdleLifetime - TimeSpan.FromMinutes(5));

        var freshBook = await AddBookAsync("Idle fresh", "ebook");
        var fresh = await UploadPieceAsync(
            freshBook,
            "fresh.epub",
            Convert.ToBase64String(oldBytes, 0, oldCut),
            offset: 0,
            totalBytes: oldBytes.Length);
        fresh.GetProperty("status").GetString().Should().Be("receiving");

        Directory.Exists(oldDirectory).Should().BeFalse("idle staging is swept when an upload starts");
        Directory.Exists(StagingDirectory(freshBook)).Should().BeTrue();

        var stale = await UploadErrorAsync(
            oldBook,
            "idle.epub",
            Convert.ToBase64String(oldBytes, oldCut, oldBytes.Length - oldCut),
            offset: oldCut,
            totalBytes: oldBytes.Length);
        stale.Should().Contain("Nostos has 0 bytes").And.Contain("Send from offset 0");
    }

    [Fact]
    public async Task At_most_two_unfinished_files_are_staged_per_connection()
    {
        var first = await AddBookAsync("Limit first", "ebook");
        var second = await AddBookAsync("Limit second", "ebook");
        var third = await AddBookAsync("Limit third", "ebook");
        var bytes = ValidEpub("Limit chapter");
        var half = bytes.Length / 2;
        var piece = Convert.ToBase64String(bytes, 0, half);

        (await UploadPieceAsync(first, "first.epub", piece, offset: 0, totalBytes: bytes.Length))
            .GetProperty("status").GetString().Should().Be("receiving");
        (await UploadPieceAsync(second, "second.epub", piece, offset: 0, totalBytes: bytes.Length))
            .GetProperty("status").GetString().Should().Be("receiving");

        var refused = await UploadErrorAsync(
            third, "third.epub", piece, offset: 0, totalBytes: bytes.Length);
        refused.Should().Contain("2 unfinished book file uploads");

        // An app cannot cancel a file it gave up on, so the oldest one makes
        // room once it is abandoned; the other keeps its bytes.
        File.SetLastWriteTimeUtc(
            Path.Combine(StagingDirectory(second), "file.part"),
            DateTime.UtcNow - McpBookFileStaging.AbandonedAfter - TimeSpan.FromMinutes(1));
        (await UploadPieceAsync(third, "third.epub", piece, offset: 0, totalBytes: bytes.Length))
            .GetProperty("status").GetString().Should().Be("receiving");
        Directory.Exists(StagingDirectory(second)).Should().BeFalse();
        (await UploadErrorAsync(second, "second.epub", piece, offset: 0, totalBytes: bytes.Length))
            .Should().Contain("2 unfinished book file uploads");

        var finished = await UploadPieceAsync(
            first,
            "first.epub",
            Convert.ToBase64String(bytes, half, bytes.Length - half),
            offset: half,
            totalBytes: bytes.Length);
        finished.GetProperty("status").GetString().Should().Be("attached");

        var started = await UploadPieceAsync(second, "second.epub", piece, offset: 0, totalBytes: bytes.Length);
        started.GetProperty("status").GetString().Should().Be("receiving");
    }

    [Fact]
    public async Task Staged_bytes_are_private_to_the_server_and_one_piece_at_a_time_is_received()
    {
        var bookId = await AddBookAsync("Private staging", "ebook");
        var bytes = ValidEpub("Private chapter");
        var half = bytes.Length / 2;
        await UploadPieceAsync(bookId, "private.epub", Convert.ToBase64String(bytes, 0, half), offset: 0, totalBytes: bytes.Length);

        if (!OperatingSystem.IsWindows())
        {
            File.GetUnixFileMode(StagingDirectory(bookId)).Should().Be(
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        var rest = Convert.ToBase64String(bytes, half, bytes.Length - half);
        using (new McpBookFileStaging(_factory.StagingRoot).TryOpen(SelfHostedBookUploadOwnerProvider.OwnerKey, bookId))
        {
            (await UploadErrorAsync(bookId, "private.epub", rest, offset: half, totalBytes: bytes.Length))
                .Should().Contain("Another piece of this file is being received");
        }

        (await UploadPieceAsync(bookId, "private.epub", rest, offset: half, totalBytes: bytes.Length))
            .GetProperty("status").GetString().Should().Be("attached");
    }

    [Fact]
    public async Task A_file_larger_than_one_service_part_is_published_in_two_parts()
    {
        var bookId = await AddBookAsync("Large book", "ebook");
        var bytes = LargeEpub(16 * 1024 * 1024 + 4096);
        bytes.Length.Should().BeGreaterThan(16 * 1024 * 1024);
        BookUploadLimits.PartCountFor(bytes.Length).Should().Be(2);

        var pieceSize = McpBookFileStaging.MaxPieceBytes;
        var offset = 0L;
        JsonElement last = default;
        var calls = 0;
        while (offset < bytes.Length)
        {
            var take = (int)Math.Min(pieceSize, bytes.Length - offset);
            last = await UploadPieceAsync(
                bookId,
                "large.epub",
                Convert.ToBase64String(bytes, (int)offset, take),
                offset: offset,
                totalBytes: bytes.Length);
            calls++;
            offset += take;
            if (offset < bytes.Length)
            {
                last.GetProperty("status").GetString().Should().Be("receiving");
                last.GetProperty("nextOffset").GetInt64().Should().Be(offset);
            }
        }

        calls.Should().Be(5);
        last.GetProperty("status").GetString().Should().Be("attached");
        last.GetProperty("receivedBytes").GetInt64().Should().Be(bytes.Length);
        (await DownloadFileAsync(bookId)).Should().Equal(bytes);
        Directory.Exists(StagingDirectory(bookId)).Should().BeFalse();
    }

    // ------------------------------------------------------------------

    private async Task<McpClient> ConnectAsync(string token)
    {
        var authed = _factory.CreateClient();
        authed.DefaultRequestHeaders.Authorization =
            new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        return await McpClient.CreateAsync(
            new HttpClientTransport(
                new HttpClientTransportOptions
                {
                    Endpoint = new Uri(authed.BaseAddress!, NostosMcp.Path),
                    TransportMode = HttpTransportMode.StreamableHttp,
                },
                authed,
                ownsHttpClient: true),
            new McpClientOptions
            {
                InitializationTimeout = TimeSpan.FromMinutes(3),
                DiscoverProbeTimeout = TimeSpan.FromMinutes(1),
            });
    }

    private async Task<JsonElement> CallAsync(string tool, Dictionary<string, object?> args)
    {
        var result = await _mcp.CallToolAsync(tool, args);
        result.IsError.Should().NotBe(true, Text(result));
        return JsonDocument.Parse(Text(result)).RootElement.Clone();
    }

    private async Task<Guid> AddBookAsync(string title, string type)
    {
        var added = await CallAsync("add_book", new()
        {
            ["title"] = title,
            ["author"] = "Test Author",
            ["type"] = type,
        });
        added.GetProperty("outcome").GetString().Should().Be("created");
        return added.GetProperty("book").GetProperty("id").GetGuid();
    }

    private async Task<CallToolResult> UploadPieceCallAsync(
        McpClient client,
        Guid bookId,
        string fileName,
        string data,
        long offset = 0,
        long? totalBytes = null,
        bool replace = false)
    {
        var args = new Dictionary<string, object?>
        {
            ["bookId"] = bookId,
            ["fileName"] = fileName,
            ["data"] = data,
            ["offset"] = offset,
            ["replace"] = replace,
        };
        if (totalBytes is not null)
            args["totalBytes"] = totalBytes.Value;
        return await client.CallToolAsync("upload_book_file", args);
    }

    private async Task<JsonElement> UploadPieceAsync(
        Guid bookId,
        string fileName,
        string data,
        long offset = 0,
        long? totalBytes = null,
        bool replace = false)
    {
        var result = await UploadPieceCallAsync(_mcp, bookId, fileName, data, offset, totalBytes, replace);
        result.IsError.Should().NotBe(true, Text(result));
        return JsonDocument.Parse(Text(result)).RootElement.Clone();
    }

    private async Task<string> UploadErrorAsync(
        Guid bookId,
        string fileName,
        string data,
        long offset = 0,
        long? totalBytes = null,
        bool replace = false)
    {
        var result = await UploadPieceCallAsync(_mcp, bookId, fileName, data, offset, totalBytes, replace);
        result.IsError.Should().BeTrue(Text(result));
        return Text(result);
    }

    private async Task<byte[]> DownloadFileAsync(Guid bookId)
    {
        var response = await _http.GetAsync($"/api/books/{bookId}/file");
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsByteArrayAsync();
    }

    private string StagingDirectory(Guid bookId) =>
        new McpBookFileStaging(_factory.StagingRoot).UploadDirectory(SelfHostedBookUploadOwnerProvider.OwnerKey, bookId);

    private static string Text(CallToolResult result) =>
        string.Concat(result.Content.OfType<TextContentBlock>().Select(c => c.Text));

    private IDbContextFactory<NostosDbContext> Contexts() =>
        _factory.Services.GetRequiredService<IDbContextFactory<NostosDbContext>>();

    private static byte[] ValidEpub(string words) =>
        TestEpub.Build(
            [("chapter.xhtml", $"<h1>Chapter</h1><p>{words}</p>")],
            "<li><a href=\"chapter.xhtml\">Chapter</a></li>");

    private static byte[] LargeEpub(int paddingBytes)
    {
        using var epub = new MemoryStream();
        using (var zip = new ZipArchive(epub, ZipArchiveMode.Create, leaveOpen: true))
        {
            void Add(string path, string text)
            {
                using var writer = new StreamWriter(zip.CreateEntry(path).Open());
                writer.Write(text);
            }

            Add("META-INF/container.xml",
                "<container xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles><rootfile full-path=\"OEBPS/content.opf\"/></rootfiles></container>");
            Add("OEBPS/content.opf",
                "<package xmlns=\"http://www.idpf.org/2007/opf\"><metadata/><manifest>"
                + "<item id=\"pad\" href=\"padding.bin\" media-type=\"application/octet-stream\"/>"
                + "<item id=\"s0\" href=\"chapter.xhtml\" media-type=\"application/xhtml+xml\"/>"
                + "</manifest><spine><itemref idref=\"s0\"/></spine></package>");
            Add("OEBPS/chapter.xhtml",
                "<html xmlns=\"http://www.w3.org/1999/xhtml\"><head><title>t</title></head><body><p>Large chapter.</p></body></html>");
            var entry = zip.CreateEntry("OEBPS/padding.bin", CompressionLevel.NoCompression);
            using var stream = entry.Open();
            var chunk = new byte[81920];
            Array.Fill(chunk, (byte)0x5A);
            var remaining = paddingBytes;
            while (remaining > 0)
            {
                var count = Math.Min(chunk.Length, remaining);
                stream.Write(chunk, 0, count);
                remaining -= count;
            }
        }

        return epub.ToArray();
    }

    /// <summary>MPEG-1 Layer III frames (128 kbps, 44.1 kHz) with empty side data.</summary>
    private static byte[] SilentMp3(int frames)
    {
        const int frameBytes = 417;
        var bytes = new byte[frames * frameBytes];
        for (var offset = 0; offset < bytes.Length; offset += frameBytes)
        {
            bytes[offset] = 0xFF;
            bytes[offset + 1] = 0xFB;
            bytes[offset + 2] = 0x90;
            bytes[offset + 3] = 0x00;
        }
        return bytes;
    }
}
