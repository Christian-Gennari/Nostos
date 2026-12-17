using FluentAssertions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Backend.Services.Library;
using Xunit;

namespace Nostos.Backend.Tests.Services.Library;

/// <summary>
/// WorkDetails.Resolve is the one place that decides what a book with several
/// editions shows (#1922): the work's own value, else the source edition's
/// (the earliest-added edition with a description, else the earliest-added).
/// The cases are the real disagreements measured in docs/editions-book-and-edition.md.
/// </summary>
public sealed class WorkDetailsResolverTests
{
    private static readonly DateTime T0 = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    private static T Edition<T>(string title, int minutes, string? description = null,
        string? subtitle = null, string? categories = null, string? published = null)
        where T : BookModel, new()
    {
        var book = new T { Id = Guid.NewGuid(), Title = title, Author = "Plato", CreatedAt = T0.AddMinutes(minutes) };
        book.Metadata.Description = description;
        book.Metadata.Subtitle = subtitle;
        book.Metadata.Categories = categories;
        book.Metadata.PublishedDate = published;
        return book;
    }

    private static WorkModel Work(string title = "The Republic") =>
        new() { Id = Guid.NewGuid(), Title = title, Author = "Plato" };

    [Fact]
    public void The_republic_shows_the_jowett_description_on_every_edition()
    {
        var jowett = Edition<EBookModel>("The Republic", 0, description: "Jowett's translation.");
        var audio = Edition<AudioBookModel>("The Republic", 1, description: "Narrated in full.");
        var penguin = Edition<PhysicalBookModel>("The Republic", 2, subtitle: "Second edition, revised");

        var details = WorkDetails.Resolve(Work(), [penguin, audio, jowett]);

        details.SourceEdition.Should().BeSameAs(jowett, "it is the earliest-added edition with a description");
        details.Description.Should().Be("Jowett's translation.");
        details.Subtitle.Should().BeNull("the source edition has none; subtitles are not mixed across editions");
    }

    [Fact]
    public void An_edition_without_a_description_is_skipped_as_the_source()
    {
        var epub = Edition<EBookModel>("Thus Spoke Zarathustra", 5, description: "A book for all and none.", subtitle: "A Book for All and None");
        var audio = Edition<AudioBookModel>("Thus Spoke Zarathustra", 0);

        var details = WorkDetails.Resolve(Work("Thus Spoke Zarathustra"), [audio, epub]);

        details.SourceEdition.Should().BeSameAs(epub);
        (details.Subtitle, details.Description).Should().Be(("A Book for All and None", "A book for all and none."));
    }

    [Fact]
    public void Without_any_description_the_earliest_added_edition_is_the_source()
    {
        var later = Edition<EBookModel>("X", 9, subtitle: "Later");
        var first = Edition<PhysicalBookModel>("X", 1, subtitle: "First");

        WorkDetails.Resolve(Work("X"), [later, first]).Subtitle.Should().Be("First");
    }

    [Fact]
    public void The_works_own_value_wins_over_every_edition()
    {
        var work = Work();
        work.Description = "What the reader wrote.";
        work.Subtitle = "Book subtitle";
        var epub = Edition<EBookModel>("The Republic", 0, description: "Provider blurb.", subtitle: "Edition subtitle");

        var details = WorkDetails.Resolve(work, [epub]);

        (details.Description, details.Subtitle).Should().Be(("What the reader wrote.", "Book subtitle"));
    }

    [Fact]
    public void Genres_are_the_case_insensitive_union_in_source_edition_order()
    {
        var audio = Edition<AudioBookModel>("War and Peace", 0, categories: "Classic Literature, fiction");
        var epub = Edition<EBookModel>("War and Peace", 1, description: "Maude translation.", categories: "Fiction, History");

        var details = WorkDetails.Resolve(Work("War and Peace"), [audio, epub]);

        details.Categories.Should().Be("Fiction, History, Classic Literature",
            "the source edition (the one with a description) comes first and 'fiction' is the same genre");
    }

    [Fact]
    public void First_published_is_never_an_editions_published_date()
    {
        var reprint = Edition<PhysicalBookModel>("The Magic Mountain", 0, description: "d", published: "2005");

        WorkDetails.Resolve(Work("The Magic Mountain"), [reprint]).FirstPublished.Should().BeNull();

        var work = Work("The Magic Mountain");
        work.FirstPublished = "1924";
        WorkDetails.Resolve(work, [reprint]).FirstPublished.Should().Be("1924");
    }

    [Fact]
    public void A_stale_work_title_from_before_the_upgrade_does_not_hide_a_rename()
    {
        // Before #1922 a rename wrote only the edition, so Work.Title can be old.
        var work = Work("Republic (draft)");
        var epub = Edition<EBookModel>("The Republic", 0);

        WorkDetails.Resolve(work, [epub]).Title.Should().Be("The Republic");
    }

    [Fact]
    public void A_translation_with_its_own_title_keeps_the_books_title()
    {
        var work = Work("The Magic Mountain");
        var german = Edition<EBookModel>("Der Zauberberg", 0, description: "Roman.");
        var english = Edition<AudioBookModel>("The Magic Mountain", 1);

        WorkDetails.Resolve(work, [german, english]).Title.Should().Be("The Magic Mountain");
    }

    [Fact]
    public void ToDto_reports_the_books_values_and_the_editions_own_exceptions()
    {
        var work = Work();
        var jowett = Edition<EBookModel>("The Republic", 0, description: "Jowett's translation.");
        var audio = Edition<AudioBookModel>("The Republic", 1, description: "Narrated in full.");
        jowett.Work = audio.Work = work;
        jowett.WorkId = audio.WorkId = work.Id;
        work.Books = [jowett, audio];

        var audioDto = audio.ToDto();
        var jowettDto = jowett.ToDto();

        audioDto.Description.Should().Be("Jowett's translation.");
        audioDto.EditionDescription.Should().Be("Narrated in full.");
        jowettDto.EditionDescription.Should().BeNull("its blurb is the book's");
        audioDto.EditionTitle.Should().BeNull();
        audioDto.OtherEditions!.Single().Id.Should().Be(jowett.Id);
    }

    [Fact]
    public void An_edition_summary_carries_its_cover_version_only_when_it_has_a_cover()
    {
        var bare = new EBookModel { Id = Guid.NewGuid(), Title = "Dune" };
        MappingExtensions.ToEditionSummary(bare).CoverVersion.Should().BeNull();

        var covered = new EBookModel { Id = Guid.NewGuid(), Title = "Dune" };
        covered.FileDetails.CoverFileName = "cover.jpg";
        covered.FileDetails.CoverVersion = "v42";
        MappingExtensions.ToEditionSummary(covered).CoverVersion.Should().Be("v42");
    }
}
