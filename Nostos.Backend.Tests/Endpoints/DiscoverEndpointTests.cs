using System.Net;
using System.Net.Http.Json;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Nostos.Backend.Data;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Providers;
using Nostos.Backend.Providers.Contracts;
using Nostos.Backend.Services.Discover;
using Nostos.Backend.Services.Library;
using Nostos.Backend.Tests.Support;
using Nostos.Shared.Dtos;
using Xunit;

namespace Nostos.Backend.Tests.Endpoints;

public sealed class DiscoverEndpointTests : IClassFixture<LibraryEndpointFactory>
{
    private readonly LibraryEndpointFactory _factory;

    public DiscoverEndpointTests(LibraryEndpointFactory factory) => _factory = factory;

    [Fact]
    public async Task Default_get_on_empty_library_returns_fresh_start_picks_and_defaults()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp();
        using var client = app.CreateClient();

        var response = await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover");

        response.Should().NotBeNull();
        var body = response!;
        body.Mood.Should().Be("all");
        body.LibraryBookCount.Should().Be(0);
        body.UsingLibrarySignals.Should().BeFalse();
        body.Preferences.Should().BeEquivalentTo(
            new DiscoverPreferencesDto(
                UseLibrary: true,
                UseNotes: true,
                IncludeShelves: true,
                InstantOnly: false,
                IncludeAudio: true,
                ExcludedCollectionIds: [],
                DismissedCount: 0));
        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.RecommendedBy.Should().Be("Discover · Fresh start");
        body.Spotlight.IsInstantDownload.Should().BeFalse();
        body.Spotlight.SourceLabel.Should().Be("Editorial shelf");
        body.Table.Should().HaveCount(6);
        body.Table.Should().OnlyContain(p => p.RecommendedBy == "Discover · Fresh start");
        body.WaitingOnShelves.Should().BeEmpty();
        body.Collections.Should().BeEmpty();
    }

    [Fact]
    public async Task Get_uses_library_signals_collections_shelves_and_reading_list_cross_reference()
    {
        await _factory.ResetStateAsync();

        var favoritesId = await SeedCollectionAsync("Favorites");
        var old = DateTime.UtcNow.AddDays(-10);

        var clarkeBookId = await SeedBookAsync(
            "Jonathan Strange & Mr Norrell",
            "Susanna Clarke",
            favorite: true,
            rating: 5,
            finished: true,
            categories: "Fantasy, Historical",
            description: "English magic and a long winter.",
            collectionId: favoritesId,
            createdAt: old);
        await SeedTopicAsync(clarkeBookId, "Architecture");

        // Owned catalog book: never recommended again.
        await SeedBookAsync(
            "The Wind in the Willows",
            "Kenneth Grahame",
            progressPercent: 50,
            createdAt: old.AddHours(1));

        var unreadId = await SeedBookAsync(
            "Unopened Book",
            "Test Author",
            progressPercent: 0,
            createdAt: old.AddDays(1),
            coverFileName: "unread-cover.jpg");

        var someday = await SeedReadingListAsync(
            "Middlemarch",
            "George Eliot",
            why: "A long winter read.",
            createdAt: old);
        var next = await SeedReadingListAsync(
            "Piranesi",
            "Susanna Clarke",
            nextPosition: 0,
            createdAt: old);

        await using var app = CreateApp();
        using var client = app.CreateClient();

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        body.UsingLibrarySignals.Should().BeTrue();
        body.LibraryBookCount.Should().Be(3);
        body.Collections.Should().ContainSingle(c => c.Name == "Favorites")
            .Which.Should().Match<DiscoverCollectionOptionDto>(c => c.Id == favoritesId && c.BookCount == 1);

        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.Title.Should().Be("Piranesi");
        body.Spotlight.RecommendedBy.Should().Be("Discover · Around your library");
        body.Spotlight.Signal.Should().Be("Because you loved Jonathan Strange & Mr Norrell");
        body.Spotlight.ReadingListEntryId.Should().Be(next.Id);
        body.Spotlight.ReadingListTier.Should().Be("next");

        body.Table.Should().Contain(p => p.Signal == "From your notes on Architecture");
        var allPicks = new[] { body.Spotlight }.Concat(body.Table).ToList();
        allPicks.Should().NotContain(p => p.Title == "The Wind in the Willows",
            "owned books are never recommended");

        body.WaitingOnShelves.Should().ContainSingle(
                s => s.Kind == "reading-list"
                    && s.Title == "Middlemarch"
                    && s.ReadingListEntryId == someday.Id
                    && s.OriginLabel == "Someday in To read")
            .Which.Why.Should().Be("A long winter read.");

        var libraryShelf = body.WaitingOnShelves
            .Should().ContainSingle(s => s.Kind == "library" && s.Title == "Unopened Book")
            .Subject;
        libraryShelf.BookId.Should().Be(unreadId);
        libraryShelf.OriginLabel.Should().Be("Not started in library");
        libraryShelf.Why.Should().Be("Waiting on your shelf whenever you want a fresh start.");
        libraryShelf.CoverUrl.Should().Be($"/api/books/{unreadId}/cover");
        libraryShelf.CoverVersion.Should().NotBeNullOrWhiteSpace();
        libraryShelf.Format.Should().Be("Ebook");
        body.WaitingOnShelves.Should().HaveCount(2);
    }

    [Fact]
    public async Task Fresh_start_ignores_library_signals_and_can_hide_shelves()
    {
        await _factory.ResetStateAsync();
        await SeedBookAsync(
            "Jonathan Strange & Mr Norrell",
            "Susanna Clarke",
            favorite: true,
            rating: 5);
        await SeedReadingListAsync("Middlemarch", "George Eliot", why: "Later.");

        await using var app = CreateApp();
        using var client = app.CreateClient();

        var before = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        before.UsingLibrarySignals.Should().BeTrue();
        before.WaitingOnShelves.Should().NotBeEmpty();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(UseLibrary: false, IncludeShelves: false));
        update.StatusCode.Should().Be(HttpStatusCode.OK);
        var prefs = (await update.Content.ReadFromJsonAsync<DiscoverPreferencesDto>())!;
        prefs.UseLibrary.Should().BeFalse();
        prefs.IncludeShelves.Should().BeFalse();
        prefs.UseNotes.Should().BeTrue("an omitted preference is left unchanged");

        var after = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        after.UsingLibrarySignals.Should().BeFalse();
        after.LibraryBookCount.Should().Be(1);
        after.Preferences.UseLibrary.Should().BeFalse();
        after.WaitingOnShelves.Should().BeEmpty();
        after.Spotlight.Should().NotBeNull();
        after.Spotlight!.RecommendedBy.Should().Be("Discover · Fresh start");
        after.Spotlight.Signal.Should().NotContain("Jonathan Strange");
        after.Table.Should().OnlyContain(p => p.RecommendedBy == "Discover · Fresh start");
    }

    [Fact]
    public async Task Excluded_collections_remove_books_from_signals_and_unread_shelves()
    {
        await _factory.ResetStateAsync();
        var hidden = await SeedCollectionAsync("Hidden");
        var visible = await SeedCollectionAsync("Visible");

        await SeedBookAsync(
            "Jonathan Strange & Mr Norrell",
            "Susanna Clarke",
            collectionId: hidden,
            favorite: true,
            rating: 5,
            createdAt: DateTime.UtcNow.AddDays(-3));
        var visibleBookId = await SeedBookAsync(
            "Unread Visible",
            "Another Author",
            collectionId: visible,
            createdAt: DateTime.UtcNow.AddDays(-2));

        await using var app = CreateApp();
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(ExcludedCollectionIds: [hidden]));
        update.StatusCode.Should().Be(HttpStatusCode.OK);
        var prefs = (await update.Content.ReadFromJsonAsync<DiscoverPreferencesDto>())!;
        prefs.ExcludedCollectionIds.Should().BeEquivalentTo([hidden]);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        body.LibraryBookCount.Should().Be(1);
        body.UsingLibrarySignals.Should().BeTrue();
        body.Collections.Should().Contain(c => c.Id == hidden && c.BookCount == 1);
        body.WaitingOnShelves.Should().ContainSingle(
            s => s.Kind == "library" && s.BookId == visibleBookId);
        body.WaitingOnShelves.Should().NotContain(s => s.Title == "Jonathan Strange & Mr Norrell");

        var allPicks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        allPicks.Should().NotContain(p => p.Signal.Contains("Jonathan Strange", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Instant_only_returns_only_provider_backed_picks()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp(StandardProviders());
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        body.Preferences.InstantOnly.Should().BeTrue();
        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.IsInstantDownload.Should().BeTrue();
        body.Spotlight.ProviderId.Should().NotBeNull();
        body.Spotlight.Key.Should().StartWith($"provider:{body.Spotlight.ProviderId}:");
        body.Table.Should().NotBeEmpty();

        var allPicks = new[] { body.Spotlight }.Concat(body.Table).ToList();
        allPicks.Should().OnlyContain(
            p => p.IsInstantDownload && p.ProviderId != null && p.ExternalId != null);
        allPicks.Should().Contain(p => p.SourceLabel == "Project Gutenberg");
        allPicks.Should().Contain(p => p.SourceLabel == "LibriVox");

        var timeMachine = allPicks.Single(p => p.Title == "The Time Machine");
        timeMachine.Key.Should().Be("provider:gutenberg:g1");
        timeMachine.CoverUrl.Should().Be("/api/providers/gutenberg/items/g1/cover");
        timeMachine.FormatLabel.Should().Be("Ebook");
        timeMachine.LengthLabel.Should().Be("~118 pages");

        var windInTheWillows = allPicks.Single(p => p.Title == "The Wind in the Willows");
        windInTheWillows.Key.Should().Be("provider:librivox:a1");
        windInTheWillows.MediaKind.Should().Be("audiobook");
        windInTheWillows.LengthLabel.Should().Be("7h 12m audio");
    }

    [Fact]
    public async Task Include_audio_false_filters_audiobook_picks()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp(StandardProviders());
        using var client = app.CreateClient();

        var before = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var beforePicks = new[] { before.Spotlight! }.Concat(before.Table).ToList();
        beforePicks.Should().Contain(
            p => p.Key == "provider:librivox:a1" && p.IsInstantDownload,
            "a provider copy replaces the editorial edition and prefers instant download");
        beforePicks.Should().NotContain(p => p.Key == "editorial:wind-in-the-willows");

        var audioMood = (await client.GetFromJsonAsync<DiscoverResponseDto>(
            "/api/discover?mood=audio&seed=0"))!;
        audioMood.Mood.Should().Be("audio");
        audioMood.Spotlight.Should().NotBeNull();
        new[] { audioMood.Spotlight! }.Concat(audioMood.Table)
            .Should().OnlyContain(p => p.MediaKind == "audiobook");

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(IncludeAudio: false));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var audioAfter = (await client.GetFromJsonAsync<DiscoverResponseDto>(
            "/api/discover?mood=audio&seed=0"))!;
        audioAfter.Preferences.IncludeAudio.Should().BeFalse();
        audioAfter.Spotlight.Should().BeNull();
        audioAfter.Table.Should().BeEmpty();

        var allMoodAfter = (await client.GetFromJsonAsync<DiscoverResponseDto>(
            "/api/discover?seed=0"))!;
        allMoodAfter.Spotlight.Should().NotBeNull();
        var picks = new[] { allMoodAfter.Spotlight! }.Concat(allMoodAfter.Table).ToList();
        picks.Should().OnlyContain(p => p.MediaKind != "audiobook");
        picks.Should().NotContain(p => p.Key == "editorial:wind-in-the-willows");
    }

    [Fact]
    public async Task Dismiss_removes_a_pick_increments_count_and_rejects_blank_key()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp();
        using var client = app.CreateClient();

        var before = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var key = before.Spotlight!.Key;

        var blank = await client.PostAsJsonAsync(
            "/api/discover/dismiss",
            new DiscoverDismissRequestDto("   "));
        blank.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        var dismissed = await client.PostAsJsonAsync(
            "/api/discover/dismiss",
            new DiscoverDismissRequestDto(key));
        dismissed.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var duplicate = await client.PostAsJsonAsync(
            "/api/discover/dismiss",
            new DiscoverDismissRequestDto(key));
        duplicate.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var after = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        after.Preferences.DismissedCount.Should().Be(1);
        after.Spotlight.Should().NotBeNull();
        var picks = new[] { after.Spotlight! }.Concat(after.Table).ToList();
        picks.Should().NotContain(p => p.Key == key);
    }

    [Fact]
    public async Task Reset_restores_defaults_and_clears_dismissed_count()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp();
        using var client = app.CreateClient();

        var initial = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var dismissedKey = initial.Spotlight!.Key;

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(
                UseLibrary: false,
                UseNotes: false,
                IncludeShelves: false,
                InstantOnly: true,
                IncludeAudio: false,
                ExcludedCollectionIds: [Guid.NewGuid()]));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var dismiss = await client.PostAsJsonAsync(
            "/api/discover/dismiss",
            new DiscoverDismissRequestDto(dismissedKey));
        dismiss.StatusCode.Should().Be(HttpStatusCode.NoContent);

        var reset = await client.PostAsync("/api/discover/reset", null);
        reset.StatusCode.Should().Be(HttpStatusCode.OK);
        var prefs = (await reset.Content.ReadFromJsonAsync<DiscoverPreferencesDto>())!;
        prefs.UseLibrary.Should().BeTrue();
        prefs.UseNotes.Should().BeTrue();
        prefs.IncludeShelves.Should().BeTrue();
        prefs.InstantOnly.Should().BeFalse();
        prefs.IncludeAudio.Should().BeTrue();
        prefs.ExcludedCollectionIds.Should().BeEmpty();
        prefs.DismissedCount.Should().Be(0);

        var after = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        after.Preferences.UseLibrary.Should().BeTrue();
        after.Preferences.UseNotes.Should().BeTrue();
        after.Preferences.IncludeShelves.Should().BeTrue();
        after.Preferences.InstantOnly.Should().BeFalse();
        after.Preferences.IncludeAudio.Should().BeTrue();
        after.Preferences.ExcludedCollectionIds.Should().BeEmpty();
        after.Preferences.DismissedCount.Should().Be(0);
        after.Spotlight!.Key.Should().Be(dismissedKey);
    }

    [Fact]
    public async Task Seed_rotation_changes_spotlight_and_order_deterministically()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp();
        using var client = app.CreateClient();

        var first = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var firstAgain = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var rotated = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=1"))!;
        var rotatedAgain = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=1"))!;

        firstAgain.Spotlight!.Key.Should().Be(first.Spotlight!.Key);
        firstAgain.Table.Select(p => p.Key).Should().Equal(first.Table.Select(p => p.Key));
        rotatedAgain.Spotlight!.Key.Should().Be(rotated.Spotlight!.Key);
        rotatedAgain.Table.Select(p => p.Key).Should().Equal(rotated.Table.Select(p => p.Key));
        rotated.Spotlight!.Key.Should().NotBe(first.Spotlight!.Key);
        rotated.Table.Select(p => p.Key).Should().NotEqual(first.Table.Select(p => p.Key));
    }

    [Fact]
    public async Task Provider_failure_does_not_fail_discover()
    {
        await _factory.ResetStateAsync();
        await using var app = CreateApp(new FailingProvider("broken", "Broken Source"));
        using var client = app.CreateClient();

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.Title.Should().Be("Piranesi");
        body.Spotlight.RecommendedBy.Should().Be("Discover · Fresh start");
    }

    [Fact]
    public async Task Unread_library_books_produce_shelf_signals_not_read_signals()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        await SeedBookAsync(
            "The Rings of Saturn",
            "W. G. Sebald",
            categories: "Nature, Essays, Walking",
            description: "A slow walk through ruins, memory and the English coast.",
            createdAt: old);

        await using var app = CreateApp();
        using var client = app.CreateClient();
        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        picks.Should().NotBeEmpty();
        var ringsSignals = picks
            .Where(p => p.Signal.Contains("The Rings of Saturn", StringComparison.Ordinal))
            .ToList();
        ringsSignals.Should().NotBeEmpty("an unread book still informs categories and keywords");
        ringsSignals.Should().OnlyContain(
            p => p.Signal == "Beside The Rings of Saturn on your shelf");
        picks.Should().NotContain(
            p => p.Signal.Contains("Because you read The Rings of Saturn", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Finished_and_favorite_books_use_finished_and_loved_signals()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        await SeedBookAsync(
            "A Swim in a Pond in the Rain",
            "George Saunders",
            finished: true,
            progressPercent: 100,
            categories: "Writing, Essays",
            description: "Russian short stories and the craft of reading.",
            createdAt: old);
        await SeedBookAsync(
            "Piranesi",
            "Susanna Clarke",
            favorite: true,
            rating: 5,
            categories: "Fantasy, Wonder",
            description: "A strange house of statues, tides and wonder.",
            createdAt: old.AddHours(1));

        await using var app = CreateApp();
        using var client = app.CreateClient();
        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        var swimSignals = picks
            .Where(p => p.Signal.Contains("A Swim in a Pond in the Rain", StringComparison.Ordinal))
            .ToList();
        swimSignals.Should().NotBeEmpty();
        swimSignals.Should().OnlyContain(
            p => p.Signal == "Because you finished A Swim in a Pond in the Rain");

        var piranesiSignals = picks
            .Where(p => p.Signal.Contains("Piranesi", StringComparison.Ordinal))
            .ToList();
        piranesiSignals.Should().NotBeEmpty();
        piranesiSignals.Should().OnlyContain(p => p.Signal == "Because you loved Piranesi");
        picks.Should().NotContain(p => p.Signal.StartsWith("Because you read", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Reading_library_book_uses_while_you_read_signal()
    {
        await _factory.ResetStateAsync();
        await SeedBookAsync(
            "Half Read Essays",
            "Test Author",
            progressPercent: 40,
            categories: "Essays, Nature",
            description: "Coastal walking essays.");

        await using var app = CreateApp();
        using var client = app.CreateClient();
        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        var signals = picks
            .Where(p => p.Signal.Contains("Half Read Essays", StringComparison.Ordinal))
            .ToList();
        signals.Should().NotBeEmpty();
        signals.Should().OnlyContain(p => p.Signal == "While you read Half Read Essays");
    }

    [Fact]
    public async Task Books_shown_waiting_on_shelves_are_not_repeated_in_picks()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        var livingMountain = await SeedReadingListAsync(
            "The Living Mountain",
            "Nan Shepherd",
            createdAt: old);
        await SeedReadingListAsync(
            "Dept. of Speculation",
            "Jenny Offill",
            createdAt: old.AddMinutes(1));
        await SeedBookAsync(
            "Mountain Notebook",
            "Test Author",
            categories: "Mountains",
            createdAt: old);

        await using var app = CreateApp();
        using var client = app.CreateClient();
        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        body.WaitingOnShelves.Should().ContainSingle(
            s => s.Title == "The Living Mountain"
                && s.ReadingListEntryId == livingMountain.Id);
        body.WaitingOnShelves.Should().ContainSingle(
            s => s.Title == "Dept. of Speculation");

        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        picks.Should().NotBeEmpty();
        picks.Should().NotContain(
            p => p.Title == "The Living Mountain",
            "a book already shown in Waiting on shelves must not appear in Spotlight or Table");
        picks.Should().NotContain(p => p.Title == "Dept. of Speculation");
    }

    [Fact]
    public async Task Next_up_books_not_on_shelves_keep_their_reading_list_metadata()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        var next = await SeedReadingListAsync(
            "Piranesi",
            "Susanna Clarke",
            nextPosition: 0,
            createdAt: old);
        await SeedReadingListAsync(
            "The Living Mountain",
            "Nan Shepherd",
            createdAt: old.AddMinutes(1));

        await using var app = CreateApp();
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(UseLibrary: false));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        body.WaitingOnShelves.Should().ContainSingle(s => s.Title == "The Living Mountain");
        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.Title.Should().Be("Piranesi");
        body.Spotlight.ReadingListEntryId.Should().Be(next.Id);
        body.Spotlight.ReadingListTier.Should().Be("next");
    }

    [Fact]
    public async Task Waiting_on_shelves_copy_varies_by_collection_category_and_recommender()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        var quietReads = await SeedCollectionAsync("Quiet Reads");
        await SeedReadingListAsync(
            "Middlemarch",
            "George Eliot",
            recommendedBy: "Maya",
            createdAt: old);
        await SeedReadingListAsync(
            "Dept. of Speculation",
            "Jenny Offill",
            createdAt: old.AddMinutes(1));
        await SeedBookAsync(
            "Collection Book",
            "Author One",
            collectionId: quietReads,
            createdAt: old);
        await SeedBookAsync(
            "Nature Book",
            "Author Two",
            categories: "Nature, Essays",
            createdAt: old.AddMinutes(1));

        await using var app = CreateApp();
        using var client = app.CreateClient();
        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;

        body.WaitingOnShelves.Should().HaveCount(4);
        body.WaitingOnShelves.Should().ContainSingle(s => s.Title == "Middlemarch")
            .Which.Why.Should().Be("Recommended by Maya · saved for someday.");
        body.WaitingOnShelves.Should().ContainSingle(s => s.Title == "Dept. of Speculation")
            .Which.Why.Should().Be("Saved to your Someday list.");
        body.WaitingOnShelves.Should().ContainSingle(s => s.Title == "Collection Book")
            .Which.Why.Should().Be("Waiting in Quiet Reads — ready whenever you are.");
        body.WaitingOnShelves.Should().ContainSingle(s => s.Title == "Nature Book")
            .Which.Why.Should().Be("A nature pick waiting on your shelf.");
    }

    [Fact]
    public async Task Multiple_library_books_produce_varied_signals_and_moods_across_picks()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        await SeedBookAsync(
            "Scottish Coast Essays",
            "Author A",
            categories: "Essays, Nature",
            description: "A slow walk along the coast, memory and essays.",
            createdAt: old);
        await SeedBookAsync(
            "Piranesi",
            "Susanna Clarke",
            favorite: true,
            rating: 5,
            categories: "Fantasy",
            description: "A strange house of statues and tides.",
            createdAt: old.AddMinutes(1));
        await SeedBookAsync(
            "A Swim in a Pond in the Rain",
            "George Saunders",
            finished: true,
            categories: "Writing",
            description: "Russian short stories and the craft of reading.",
            createdAt: old.AddMinutes(2));
        await SeedBookAsync(
            "Designing Data-Intensive Applications",
            "Martin Kleppmann",
            progressPercent: 35,
            categories: "Technology, Software",
            description: "Reliable data systems at scale.",
            createdAt: old.AddMinutes(3));

        await using var app = CreateApp();
        using var client = app.CreateClient();
        var first = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var firstAgain = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var rotated = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=3"))!;

        var picks = new[] { first.Spotlight! }.Concat(first.Table).ToList();
        picks.Should().HaveCount(7);

        var signals = picks.Select(p => p.Signal).ToList();
        string[] sourceTitles =
        [
            "Scottish Coast Essays",
            "Piranesi",
            "A Swim in a Pond in the Rain",
            "Designing Data-Intensive Applications",
        ];
        var referenced = sourceTitles
            .Select(title => signals.Count(s => s.Contains(title, StringComparison.Ordinal)))
            .ToList();
        referenced.Count(count => count > 0).Should().BeGreaterThanOrEqualTo(
            2,
            "more than one library book should shape the picks");
        referenced.Should().OnlyContain(
            count => count <= 2,
            "soft diversity prefers at most two picks per source book");

        var selectedMoods = DiscoverEditorialCatalog.Books
            .Where(book => picks.Any(p => p.Title == book.Title))
            .SelectMany(book => book.Moods)
            .Distinct(StringComparer.Ordinal)
            .ToList();
        selectedMoods.Should().HaveCountGreaterThanOrEqualTo(
            2,
            "picks should spread across distinct moods");

        firstAgain.Spotlight!.Key.Should().Be(first.Spotlight!.Key);
        firstAgain.Table.Select(p => p.Key).Should().Equal(first.Table.Select(p => p.Key));
        rotated.Spotlight!.Key.Should().NotBe(first.Spotlight!.Key);
    }

    [Fact]
    public async Task Provider_search_filters_noisy_multi_volume_titles_and_keeps_clean_items()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "gutenberg",
            "Project Gutenberg",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "gutenberg",
                    "origen",
                    ProviderMediaKind.Ebook,
                    "The writings of Origen, Vol. 1 (of 2)",
                    "Origen",
                    description: "Ancient theological writings."),
                ProviderBook(
                    "gutenberg",
                    "complete-works",
                    ProviderMediaKind.Ebook,
                    "Complete Works of Plato, Volume 2",
                    "Plato"),
                ProviderBook(
                    "gutenberg",
                    "long-archival",
                    ProviderMediaKind.Ebook,
                    "A very long archival title that goes on and on about many subjects and includes an extended subtitle well beyond ninety characters",
                    "Anonymous"),
                ProviderBook(
                    "gutenberg",
                    "g1",
                    ProviderMediaKind.Ebook,
                    "The Time Machine",
                    "H. G. Wells",
                    description: "A time traveller journeys to the year 802,701."),
                ProviderBook(
                    "gutenberg",
                    "g2",
                    ProviderMediaKind.Ebook,
                    "The Yellow Wallpaper",
                    "Charlotte Perkins Gilman"),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();

        picks.Should().Contain(p => p.Title == "The Time Machine");
        picks.Should().Contain(p => p.Title == "The Yellow Wallpaper");
        picks.Should().NotContain(p => p.Title.StartsWith("The writings of Origen", StringComparison.Ordinal));
        picks.Should().NotContain(p => p.Title.StartsWith("Complete Works", StringComparison.Ordinal));
        picks.Should().NotContain(p => p.Title.StartsWith("A very long archival", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Provider_items_use_clean_description_and_status_aware_library_signal()
    {
        await _factory.ResetStateAsync();
        var old = DateTime.UtcNow.AddDays(-5);
        await SeedBookAsync(
            "Jonathan Strange & Mr Norrell",
            "Susanna Clarke",
            favorite: true,
            rating: 5,
            createdAt: old);

        var provider = new FakeProvider(
            "gutenberg",
            "Project Gutenberg",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "gutenberg",
                    "grace-adieu",
                    ProviderMediaKind.Ebook,
                    "The Ladies of Grace Adieu",
                    "Susanna Clarke",
                    description: "<p>A luminous collection of short stories set in the world of <em>Jonathan Strange &amp; Mr Norrell</em>.</p><p>Each tale is told with wit and quiet magic, and every page glows with the same strange warmth that made the novel so beloved by readers everywhere.</p>"),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();

        var editorialPick = picks.Should()
            .ContainSingle(p => p.Key == "editorial:piranesi").Subject;
        editorialPick.SourceLabel.Should().Be("Editorial shelf");
        editorialPick.Signal.Should().Be("Because you loved Jonathan Strange & Mr Norrell");

        var providerPick = picks.Should()
            .ContainSingle(p => p.Key == "provider:gutenberg:grace-adieu").Subject;
        providerPick.SourceLabel.Should().Be("Project Gutenberg");
        providerPick.Why.Should().Be(
            "A luminous collection of short stories set in the world of Jonathan Strange & Mr Norrell.");
        providerPick.Why.Length.Should().BeLessThanOrEqualTo(160);
        providerPick.Why.Should().NotContain("<");
        providerPick.Signal.Should().Be("Because you loved Jonathan Strange & Mr Norrell");

        picks.Should().OnlyContain(
            p => !p.Signal.Contains("Because you liked", StringComparison.Ordinal));
        body.Spotlight!.IsInstantDownload.Should().BeFalse();
    }

    [Fact]
    public async Task Provider_description_keeps_short_first_sentence_or_trims_on_clean_word_boundary()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "gutenberg",
            "Project Gutenberg",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "gutenberg",
                    "two-treatises",
                    ProviderMediaKind.Ebook,
                    "Two Treatises of Government",
                    "John Locke",
                    description: "A foundational work of political philosophy defends the natural rights of the individual, freedom of conscience, and resistance to tyranny through a careful account of property, family, and lawful government."),
                ProviderBook(
                    "gutenberg",
                    "short-sentence",
                    ProviderMediaKind.Ebook,
                    "A Short Political Essay",
                    "John Locke",
                    description: "First published in 1689, Two Treatises of Government is a foundational work of political philosophy. It argues for natural rights, individual freedom, and the consent of the governed, and it defends resistance to tyranny."),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();

        var trimmed = picks.Single(p => p.Key == "provider:gutenberg:two-treatises");
        trimmed.Why.Should().EndWith("…");
        trimmed.Why.Should().NotContain("...");
        trimmed.Why.Should().NotContain(", and…");
        trimmed.Why.Should().NotContain(" and…");
        trimmed.Why.Should().Be("A foundational work of political philosophy defends the natural rights of the individual, freedom of conscience…");

        var sentence = picks.Single(p => p.Key == "provider:gutenberg:short-sentence");
        sentence.Why.Should().Be(
            "First published in 1689, Two Treatises of Government is a foundational work of political philosophy.");
        sentence.Why.Should().NotContain("…");
    }

    [Fact]
    public async Task Spotlight_prefers_curated_pick_while_table_blends_instant_downloads()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "gutenberg",
            "Project Gutenberg",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook("gutenberg", "g1", ProviderMediaKind.Ebook, "The Time Machine", "H. G. Wells"),
                ProviderBook("gutenberg", "g2", ProviderMediaKind.Ebook, "The Yellow Wallpaper", "Charlotte Perkins Gilman"),
                ProviderBook("gutenberg", "g3", ProviderMediaKind.Ebook, "The Island of Doctor Moreau", "H. G. Wells"),
                ProviderBook("gutenberg", "g4", ProviderMediaKind.Ebook, "The Invisible Man", "H. G. Wells"),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.IsInstantDownload.Should().BeFalse(
            "curated picks win Spotlight when both editorial and bare provider picks exist");
        body.Spotlight.SourceLabel.Should().Be("Editorial shelf");

        var table = body.Table;
        table.Should().Contain(p => p.Key == "provider:gutenberg:g1");
        table.Should().Contain(p => p.Key == "provider:gutenberg:g2");
        table.Should().Contain(p => p.Key == "provider:gutenberg:g3");
        table.Where(p => p.IsInstantDownload).Should().HaveCount(3);
        table.Where(p => p.IsInstantDownload).Should().OnlyContain(
            p => p.Why == "A free copy from Project Gutenberg, ready to add when you are.");
        table.Should().Contain(p => !p.IsInstantDownload);

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var instantOnly = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?seed=0"))!;
        instantOnly.Spotlight.Should().NotBeNull();
        instantOnly.Spotlight!.IsInstantDownload.Should().BeTrue();
        instantOnly.Spotlight.ProviderId.Should().Be("gutenberg");
        instantOnly.Table.Should().OnlyContain(p => p.IsInstantDownload);
    }

    [Fact]
    public async Task Short_mood_excludes_long_provider_novels_and_keeps_short_collections()
    {
        await _factory.ResetStateAsync();
        await SeedBookAsync(
            "The Magic Mountain",
            "Thomas Mann",
            favorite: true,
            rating: 5,
            finished: true);

        var standardEbooks = new FakeProvider(
            "standard-ebooks",
            "Standard Ebooks",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "standard-ebooks",
                    "thomas-mann~buddenbrooks",
                    ProviderMediaKind.Ebook,
                    "Buddenbrooks",
                    "Thomas Mann",
                    categories: "Germany--Fiction, Domestic fiction, Families--Fiction, Fiction",
                    description: "A sweeping multi-generational novel following four generations of a merchant family."),
                ProviderBook(
                    "standard-ebooks",
                    "thomas-mann~short-fiction",
                    ProviderMediaKind.Ebook,
                    "Short Fiction",
                    "Thomas Mann",
                    categories: "Fiction, Shorts",
                    description: "A collection of Thomas Mann's shorter fiction and novellas."),
                ProviderBook(
                    "standard-ebooks",
                    "short-novella",
                    ProviderMediaKind.Ebook,
                    "A Brief Novella",
                    "Stefan Zweig",
                    pageCount: 120,
                    description: "A taut novella set on an ocean liner."),
                ProviderBook(
                    "standard-ebooks",
                    "massive-epic",
                    ProviderMediaKind.Ebook,
                    "A Massive Epic",
                    "Leo Tolstoy",
                    pageCount: 750,
                    categories: "Shorts",
                    description: "Explicit page counts above 250 must be rejected even if tagged Shorts."),
            ]);

        var librivox = new FakeProvider(
            "librivox",
            "LibriVox",
            ProviderCapabilities.AudiobookAcquisition,
            [
                ProviderBook(
                    "librivox",
                    "brief-audio",
                    ProviderMediaKind.Audiobook,
                    "Brief Stories",
                    "Anton Chekhov",
                    duration: "02:15:00",
                    description: "Three concise stories read aloud."),
                ProviderBook(
                    "librivox",
                    "long-audio",
                    ProviderMediaKind.Audiobook,
                    "The Wind in the Willows",
                    "Kenneth Grahame",
                    duration: "07:12:00",
                    description: "A full-length pastoral classic."),
                ProviderBook(
                    "librivox",
                    "epic-audio",
                    ProviderMediaKind.Audiobook,
                    "War and Peace",
                    "Leo Tolstoy",
                    duration: "61:05:00",
                    description: "An unabridged recording exceeding 24 hours."),
            ]);

        await using var app = CreateApp(standardEbooks, librivox);
        using var client = app.CreateClient();

        // Mixed editorial + provider response (the exact user-reported scenario).
        var mixed = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=short&seed=0"))!;
        var mixedPicks = new[] { mixed.Spotlight! }.Concat(mixed.Table).ToList();
        mixedPicks.Should().NotContain(p => p.Title == "Buddenbrooks");
        mixedPicks.Should().NotContain(p => p.Title == "A Massive Epic");
        mixedPicks.Should().NotContain(p => p.Title == "The Wind in the Willows");
        mixedPicks.Should().NotContain(p => p.Title == "War and Peace");
        mixedPicks.Should().Contain(p => p.Key == "provider:standard-ebooks:thomas-mann~short-fiction");

        // Instant-only short mood confirms every short provider item is accepted and all long ones are filtered.
        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var instant = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=short&seed=0"))!;
        var instantKeys = new[] { instant.Spotlight! }.Concat(instant.Table).Select(p => p.Key).ToList();
        instantKeys.Should().BeEquivalentTo([
            "provider:standard-ebooks:thomas-mann~short-fiction",
            "provider:standard-ebooks:short-novella",
            "provider:librivox:brief-audio",
        ]);
    }

    [Fact]
    public async Task Audio_length_formats_durations_over_24_hours()
    {
        await _factory.ResetStateAsync();
        var librivox = new FakeProvider(
            "librivox",
            "LibriVox",
            ProviderCapabilities.AudiobookAcquisition,
            [
                ProviderBook(
                    "librivox",
                    "long-recording",
                    ProviderMediaKind.Audiobook,
                    "Les Miserables",
                    "Victor Hugo",
                    duration: "25:10:00",
                    description: "An unabridged LibriVox recording."),
            ]);

        await using var app = CreateApp(librivox);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=audio&seed=0"))!;
        body.Spotlight.Should().NotBeNull();
        body.Spotlight!.Key.Should().Be("provider:librivox:long-recording");
        body.Spotlight.LengthLabel.Should().Be("25h 10m audio");
    }

    [Fact]
    public async Task Short_mood_with_instant_only_reserves_curated_query_when_library_author_only_has_long_novels()
    {
        await _factory.ResetStateAsync();
        await SeedBookAsync(
            "The Magic Mountain",
            "Thomas Mann",
            favorite: true,
            rating: 5,
            finished: true);

        var provider = new FakeProvider(
            "standard-ebooks",
            "Standard Ebooks",
            ProviderCapabilities.EbookAcquisition,
            query => query.Query.Contains("Thomas Mann", StringComparison.OrdinalIgnoreCase)
                ? [
                    ProviderBook(
                        "standard-ebooks",
                        "thomas-mann~buddenbrooks",
                        ProviderMediaKind.Ebook,
                        "Buddenbrooks",
                        "Thomas Mann",
                        categories: "Germany--Fiction, Domestic fiction, Fiction"),
                ]
                : [
                    ProviderBook(
                        "standard-ebooks",
                        "franz-kafka~the-metamorphosis",
                        ProviderMediaKind.Ebook,
                        "The Metamorphosis",
                        "Franz Kafka",
                        categories: "Fiction, Shorts",
                        description: "Gregor Samsa wakes to find himself transformed into a monstrous insect."),
                ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=short&seed=0"))!;
        provider.RecordedQueries.Should().Contain(q => q.Contains("Thomas Mann", StringComparison.OrdinalIgnoreCase));
        provider.RecordedQueries.Should().Contain(q => !q.Contains("Thomas Mann", StringComparison.OrdinalIgnoreCase));

        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        picks.Should().NotContain(p => p.Title == "Buddenbrooks");
        picks.Should().ContainSingle(p => p.Key == "provider:standard-ebooks:franz-kafka~the-metamorphosis");
    }

    [Fact]
    public async Task Essays_mood_filters_provider_items_to_nonfiction_and_excludes_novels()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "standard-ebooks",
            "Standard Ebooks",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "standard-ebooks",
                    "thomas-mann~buddenbrooks",
                    ProviderMediaKind.Ebook,
                    "Buddenbrooks",
                    "Thomas Mann",
                    categories: "Germany--Fiction, Domestic fiction, Fiction"),
                ProviderBook(
                    "standard-ebooks",
                    "philosophical-novel",
                    ProviderMediaKind.Ebook,
                    "The Brothers Karamazov",
                    "Fyodor Dostoevsky",
                    categories: "Philosophy--Fiction, Fiction"),
                ProviderBook(
                    "standard-ebooks",
                    "michel-de-montaigne~essays",
                    ProviderMediaKind.Ebook,
                    "Essays",
                    "Michel de Montaigne",
                    categories: "Essays, Nonfiction, Philosophy",
                    description: "Candid, wide-ranging reflections on human nature."),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=essays&seed=0"))!;
        var keys = new[] { body.Spotlight! }.Concat(body.Table).Select(p => p.Key).ToList();
        keys.Should().Equal("provider:standard-ebooks:michel-de-montaigne~essays");
    }

    [Fact]
    public async Task Atmospheric_mood_filters_provider_items_to_atmospheric_genres()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "standard-ebooks",
            "Standard Ebooks",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "standard-ebooks",
                    "thomas-mann~buddenbrooks",
                    ProviderMediaKind.Ebook,
                    "Buddenbrooks",
                    "Thomas Mann",
                    categories: "Germany--Fiction, Domestic fiction, Fiction"),
                ProviderBook(
                    "standard-ebooks",
                    "henry-james~the-turn-of-the-screw",
                    ProviderMediaKind.Ebook,
                    "The Turn of the Screw",
                    "Henry James",
                    categories: "Gothic fiction, Ghost stories, Horror tales",
                    description: "A governess at an isolated country estate grows convinced the children are haunted."),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=atmospheric&seed=0"))!;
        var keys = new[] { body.Spotlight! }.Concat(body.Table).Select(p => p.Key).ToList();
        keys.Should().Equal("provider:standard-ebooks:henry-james~the-turn-of-the-screw");
    }

    [Fact]
    public async Task Filtered_mood_prefers_distinct_source_books_before_repeating_one()
    {
        await _factory.ResetStateAsync();
        await SeedBookAsync(
            "Meaning in Life and Why It Matters",
            "Susan Wolf",
            categories: "philosophy, meaning, ethics, existentialism",
            favorite: true,
            rating: 5,
            finished: true);
        await SeedBookAsync(
            "Nausea",
            "Jean-Paul Sartre",
            categories: "literature, modernism, consciousness, city",
            favorite: true,
            rating: 5,
            finished: true);
        await SeedBookAsync(
            "The Waves",
            "Virginia Woolf",
            categories: "memory, time, sea, solitude",
            favorite: true,
            rating: 5,
            finished: true);

        await using var app = CreateApp();
        using var client = app.CreateClient();

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=short&seed=0"))!;
        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();
        picks.Count.Should().BeGreaterThanOrEqualTo(3);

        // Spotlight and the first table pick should not repeat the exact same
        // source book when other distinct sources matched the mood.
        picks[0].Signal.Should().NotBe(picks[1].Signal);
    }

    [Fact]
    public async Task Audio_mood_with_audio_disabled_skips_provider_queries()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "librivox",
            "LibriVox",
            ProviderCapabilities.AudiobookAcquisition,
            [
                ProviderBook(
                    "librivox",
                    "audio-1",
                    ProviderMediaKind.Audiobook,
                    "The Odyssey",
                    "Homer",
                    duration: "08:00:00"),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(IncludeAudio: false));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=audio&seed=0"))!;
        provider.RecordedQueries.Should().BeEmpty();
        body.Spotlight.Should().BeNull();
        body.Table.Should().BeEmpty();
    }

    [Fact]
    public async Task Provider_description_ignores_abbreviations_and_keeps_short_two_sentence_blurbs()
    {
        await _factory.ResetStateAsync();
        var provider = new FakeProvider(
            "standard-ebooks",
            "Standard Ebooks",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "standard-ebooks",
                    "mr-darcy",
                    ProviderMediaKind.Ebook,
                    "Pride and Prejudice",
                    "Jane Austen",
                    description:
                        "When Elizabeth Bennet meets the proud Mr. Darcy in Regency Hertfordshire, both must overcome first impressions. " +
                        "Their sparring unfolds across country balls, family scandals, and letters that slowly reveal each character."),
                ProviderBook(
                    "standard-ebooks",
                    "two-short",
                    ProviderMediaKind.Ebook,
                    "A Brief Tale",
                    "W. G. Author",
                    description:
                        "A quiet story of winter. It follows one traveller across an empty coast before nightfall. " +
                        "Later chapters expand into a long chronicle of towns, ferries, archives, and letters written over thirty years."),
            ]);

        await using var app = CreateApp(provider);
        using var client = app.CreateClient();

        var update = await client.PutAsJsonAsync(
            "/api/discover/preferences",
            new UpdateDiscoverPreferencesDto(InstantOnly: true));
        update.StatusCode.Should().Be(HttpStatusCode.OK);

        var body = (await client.GetFromJsonAsync<DiscoverResponseDto>("/api/discover?mood=all&seed=0"))!;
        var picks = new[] { body.Spotlight! }.Concat(body.Table).ToList();

        var darcy = picks.Single(p => p.Key == "provider:standard-ebooks:mr-darcy");
        darcy.Why.Should().Be(
            "When Elizabeth Bennet meets the proud Mr. Darcy in Regency Hertfordshire, both must overcome first impressions.");

        var twoShort = picks.Single(p => p.Key == "provider:standard-ebooks:two-short");
        twoShort.Why.Should().Be(
            "A quiet story of winter. It follows one traveller across an empty coast before nightfall.");
    }

    // ------------------------------------------------------------------
    // Host and provider helpers
    // ------------------------------------------------------------------

    /// <summary>
    /// A deterministic host with only the providers named here. Passing none
    /// replaces every real provider with an empty registry, so tests never
    /// reach the network.
    /// </summary>
    private WebApplicationFactory<Program> CreateApp(params IContentProvider[] providers) =>
        _factory.WithWebHostBuilder(builder =>
        {
            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IContentProvider>();
                services.RemoveAll<IProviderRegistry>();
                foreach (var provider in providers)
                    services.AddSingleton<IContentProvider>(provider);
                services.AddSingleton<IProviderRegistry, ProviderRegistry>();
            });
        });

    private static IContentProvider[] StandardProviders() =>
    [
        new FakeProvider(
            "gutenberg",
            "Project Gutenberg",
            ProviderCapabilities.EbookAcquisition,
            [
                ProviderBook(
                    "gutenberg",
                    "g1",
                    ProviderMediaKind.Ebook,
                    "The Time Machine",
                    "H. G. Wells",
                    pageCount: 118,
                    publishedDate: "1895",
                    withCover: true),
                ProviderBook(
                    "gutenberg",
                    "g2",
                    ProviderMediaKind.Ebook,
                    "The Yellow Wallpaper",
                    "Charlotte Perkins Gilman",
                    pageCount: 64,
                    publishedDate: "1892"),
            ]),
        new FakeProvider(
            "librivox",
            "LibriVox",
            ProviderCapabilities.AudiobookAcquisition,
            [
                ProviderBook(
                    "librivox",
                    "a1",
                    ProviderMediaKind.Audiobook,
                    "The Wind in the Willows",
                    "Kenneth Grahame",
                    duration: "07:12:00",
                    publishedDate: "1908"),
                ProviderBook(
                    "librivox",
                    "a2",
                    ProviderMediaKind.Audiobook,
                    "Persuasion",
                    "Jane Austen",
                    duration: "07:30:00",
                    publishedDate: "1817"),
            ]),
    ];

    private static ProviderItem ProviderBook(
        string providerId,
        string externalId,
        ProviderMediaKind kind,
        string title,
        string author,
        string? duration = null,
        int? pageCount = null,
        string? publishedDate = null,
        bool withCover = false,
        string? description = null,
        string? categories = null,
        string? subtitle = null) =>
        new(
            ProviderId: providerId,
            ExternalId: externalId,
            MediaKind: kind,
            Metadata: new ProviderMetadata(
                Title: title,
                Author: author,
                Subtitle: subtitle,
                Description: description,
                Categories: categories,
                PublishedDate: publishedDate,
                Duration: duration,
                PageCount: pageCount),
            Assets: [],
            Cover: withCover
                ? new ProviderCover(new Uri($"https://covers.example.com/{externalId}.png"), "image/png", ".png")
                : null);

    private sealed class FakeProvider :
        IContentProvider,
        IProviderSearch,
        IProviderAcquisitionPlanner,
        IProviderDownloadPolicy
    {
        private readonly Func<ProviderSearchQuery, IReadOnlyList<ProviderItem>> _handler;
        private readonly System.Collections.Concurrent.ConcurrentQueue<string> _recordedQueries = new();

        public FakeProvider(
            string id,
            string displayName,
            ProviderCapabilities acquisition,
            IReadOnlyList<ProviderItem> items)
            : this(id, displayName, acquisition, _ => items)
        {
        }

        public FakeProvider(
            string id,
            string displayName,
            ProviderCapabilities acquisition,
            Func<ProviderSearchQuery, IReadOnlyList<ProviderItem>> handler)
        {
            Id = id;
            DisplayName = displayName;
            Capabilities = ProviderCapabilities.Search | acquisition;
            _handler = handler;
        }

        public string Id { get; }
        public string DisplayName { get; }
        public ProviderCapabilities Capabilities { get; }
        public string? RightsNotice => null;
        public bool EnabledByDefault => true;
        public IReadOnlyList<string> AllowedHosts => ["example.com"];
        public long MaxBytesPerPart => 1;
        public long MaxTotalBytes => 1;
        public int MaxParts => 1;
        public IReadOnlyList<string> RecordedQueries => _recordedQueries.ToArray();

        public Task<ProviderSearchPage> SearchAsync(
            ProviderSearchQuery query, CancellationToken ct)
        {
            _recordedQueries.Enqueue(query.Query);
            return Task.FromResult(new ProviderSearchPage(_handler(query)));
        }

        public Task<ProviderAcquisitionPlan?> PlanAcquisitionAsync(
            ProviderAcquisitionRequest request, CancellationToken ct) =>
            Task.FromResult<ProviderAcquisitionPlan?>(null);
    }

    private sealed class FailingProvider :
        IContentProvider,
        IProviderSearch,
        IProviderAcquisitionPlanner,
        IProviderDownloadPolicy
    {
        public FailingProvider(string id, string displayName)
        {
            Id = id;
            DisplayName = displayName;
        }

        public string Id { get; }
        public string DisplayName { get; }
        public ProviderCapabilities Capabilities =>
            ProviderCapabilities.Search | ProviderCapabilities.EbookAcquisition;
        public string? RightsNotice => null;
        public bool EnabledByDefault => true;
        public IReadOnlyList<string> AllowedHosts => ["example.com"];
        public long MaxBytesPerPart => 1;
        public long MaxTotalBytes => 1;
        public int MaxParts => 1;

        public Task<ProviderSearchPage> SearchAsync(
            ProviderSearchQuery query, CancellationToken ct) =>
            Task.FromException<ProviderSearchPage>(
                ProviderException.UnavailableFor(Id, "test failure"));

        public Task<ProviderAcquisitionPlan?> PlanAcquisitionAsync(
            ProviderAcquisitionRequest request, CancellationToken ct) =>
            Task.FromResult<ProviderAcquisitionPlan?>(null);
    }

    // ------------------------------------------------------------------
    // Seed helpers
    // ------------------------------------------------------------------

    private async Task<Guid> SeedCollectionAsync(string name)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var collection = new CollectionModel { Name = name };
        db.Collections.Add(collection);
        await db.SaveChangesAsync();
        return collection.Id;
    }

    private async Task<Guid> SeedBookAsync(
        string title,
        string author,
        string? isbn = null,
        Guid? collectionId = null,
        bool favorite = false,
        int rating = 0,
        int progressPercent = 0,
        bool finished = false,
        string? categories = null,
        string? description = null,
        DateTime? createdAt = null,
        string? coverFileName = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();

        var stamp = createdAt ?? DateTime.UtcNow;
        var work = new WorkModel
        {
            Title = title,
            Author = author,
            NormalizedTitle = BookIdentityNormalizer.NormalizeTitle(title),
            NormalizedAuthor = BookIdentityNormalizer.NormalizeAuthor(author),
            IsFavorite = favorite,
            Rating = rating,
            Categories = categories,
            Description = description,
            CreatedAt = stamp,
        };

        var book = new EBookModel
        {
            Title = title,
            Author = author,
            Isbn = isbn,
            NormalizedIsbn = BookIdentityNormalizer.NormalizeIsbn(isbn),
            Work = work,
            WorkId = work.Id,
            CreatedAt = stamp,
        };
        book.Progress.ProgressPercent = progressPercent;
        if (finished)
            book.Progress.FinishedAt = stamp.AddHours(1);
        if (coverFileName is not null)
            book.FileDetails.SetCover(coverFileName);

        db.Works.Add(work);
        db.Books.Add(book);
        if (collectionId is { } cid)
        {
            db.BookCollections.Add(new BookCollectionModel
            {
                BookId = book.Id,
                CollectionId = cid,
            });
        }

        await db.SaveChangesAsync();
        return book.Id;
    }

    private async Task SeedTopicAsync(Guid bookId, string topicName)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var topic = new TopicModel { Topic = topicName };
        var note = new NoteModel
        {
            BookId = bookId,
            Content = "A note worth keeping.",
        };
        db.Topics.Add(topic);
        db.Notes.Add(note);
        db.NoteTopics.Add(new NoteTopicModel
        {
            NoteId = note.Id,
            TopicId = topic.Id,
        });
        await db.SaveChangesAsync();
    }

    private async Task<ReadingListEntryModel> SeedReadingListAsync(
        string title,
        string? author = null,
        string? isbn = null,
        string? why = null,
        string? recommendedBy = null,
        int? nextPosition = null,
        DateTime? createdAt = null)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<NostosDbContext>();
        var entry = new ReadingListEntryModel
        {
            Title = title,
            Author = author,
            Isbn = BookIdentityNormalizer.NormalizeIsbn(isbn),
            Why = why,
            RecommendedBy = recommendedBy,
            NextPosition = nextPosition,
            CreatedAt = createdAt ?? DateTime.UtcNow,
        };
        db.ReadingListEntries.Add(entry);
        await db.SaveChangesAsync();
        return entry;
    }
}
