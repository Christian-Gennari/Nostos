using System.Text.Json;
using FluentAssertions;
using Nostos.Backend.Data.Models;
using Nostos.Backend.Mapping;
using Nostos.Backend.Services;
using Nostos.Backend.Services.Library;
using Xunit;

namespace Nostos.Backend.Tests.Services.Library;

/// <summary>
/// The one resolver for a book's descriptive values (#1922): the work's own
/// value when set, else the source edition (earliest-added edition with a
/// description, else earliest-added); categories are the case-insensitive
/// union in source-edition order; the edition's own title/subtitle/blurb ride
/// along on the DTO only when they differ from the book's.
/// </summary>
public sealed class WorkDetailsTests
{
    private static readonly DateTime Base = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void Republic_shows_the_source_editions_blurb_and_lists_each_editions_own_blurb()
    {
        var work = new WorkModel { Title = "The Republic", Author = "Plato" };
        var epub = Edition(work, "ebook", "1", Base, "The Republic", "Plato", new BookMetadata
        {
            Subtitle = "Translated by Benjamin Jowett",
            Description = "Jowett's translation of the Republic.",
            Categories = "Fiction, Classic Literature",
            Series = "Republic",
            VolumeNumber = "1",
            PublishedDate = "1900",
        });
        var audio = Edition(work, "audiobook", "2", Base.AddDays(1), "The Republic", "Plato", new BookMetadata
        {
            Description = "An audiobook blurb about the narration.",
            Categories = "fiction, Philosophy",
        });
        var penguin = Edition(work, "physical", "3", Base.AddDays(2), "The Republic", "Plato", new BookMetadata());

        var resolved = WorkDetails.Resolve(work, [penguin, audio, epub]);

        resolved.Title.Should().Be("The Republic");
        resolved.Author.Should().Be("Plato");
        resolved.Subtitle.Should().Be("Translated by Benjamin Jowett");
        resolved.Description.Should().Be("Jowett's translation of the Republic.");
        resolved.Categories.Should().Be("Fiction, Classic Literature, Philosophy",
            "the union is case-insensitive, de-duplicated, source edition first");
        resolved.Series.Should().Be("Republic");
        resolved.VolumeNumber.Should().Be("1");
        resolved.FirstPublished.Should().BeNull("an edition's published date is not the first publication");
        resolved.SourceEdition!.Id.Should().Be(epub.Id);

        var epubDto = epub.ToDto(editions: [epub, audio, penguin]);
        epubDto.Description.Should().Be("Jowett's translation of the Republic.");
        epubDto.EditionDescription.Should().BeNull("the edition's blurb equals the book's");
        epubDto.EditionSubtitle.Should().BeNull();
        epubDto.EditionTitle.Should().BeNull();

        var audioDto = audio.ToDto(editions: [epub, audio, penguin]);
        audioDto.Description.Should().Be("Jowett's translation of the Republic.",
            "the book's synopsis does not switch when another edition is viewed");
        audioDto.EditionDescription.Should().Be("An audiobook blurb about the narration.");
        audioDto.EditionSubtitle.Should().BeNull("the audiobook has no subtitle of its own");
        audioDto.EditionTitle.Should().BeNull();

        var penguinDto = penguin.ToDto(editions: [epub, audio, penguin]);
        penguinDto.Description.Should().Be("Jowett's translation of the Republic.",
            "an edition with no blurb shows the book's instead of no description");
        penguinDto.EditionDescription.Should().BeNull();
    }

    [Fact]
    public void Zarathustra_audiobook_shows_the_epubs_subtitle_and_description_without_an_edition_exception()
    {
        var work = new WorkModel { Title = "Thus Spoke Zarathustra", Author = "Friedrich Nietzsche" };
        var epub = Edition(work, "ebook", "1", Base, "Thus Spoke Zarathustra", "Friedrich Nietzsche", new BookMetadata
        {
            Subtitle = "A Book for All and None",
            Description = "The EPUB blurb.",
            Series = "Nietzsche",
            PublishedDate = "1883",
        });
        var audio = Edition(work, "audiobook", "2", Base.AddHours(1), "Thus Spoke Zarathustra", "Friedrich Nietzsche",
            new BookMetadata());

        var dto = audio.ToDto(editions: [epub, audio]);

        dto.Subtitle.Should().Be("A Book for All and None");
        dto.Description.Should().Be("The EPUB blurb.");
        dto.Series.Should().Be("Nietzsche");
        dto.FirstPublished.Should().BeNull();
        dto.EditionSubtitle.Should().BeNull();
        dto.EditionDescription.Should().BeNull();
        dto.EditionTitle.Should().BeNull();
    }

    [Fact]
    public void Magic_Mountain_with_identical_descriptions_has_no_edition_exception_on_either_edition()
    {
        var work = new WorkModel { Title = "The Magic Mountain", Author = "Thomas Mann" };
        var epub = Edition(work, "ebook", "1", Base, "The Magic Mountain", "Thomas Mann", new BookMetadata
        {
            Description = "Same synopsis copied to both editions.",
        });
        var audio = Edition(work, "audiobook", "2", Base.AddHours(1), "The Magic Mountain", "Thomas Mann",
            new BookMetadata { Description = "Same synopsis copied to both editions." });

        epub.ToDto(editions: [epub, audio]).EditionDescription.Should().BeNull();
        audio.ToDto(editions: [epub, audio]).EditionDescription.Should().BeNull();
    }

    [Fact]
    public void Source_edition_is_the_earliest_with_a_description_even_when_an_earlier_edition_exists()
    {
        var work = new WorkModel { Title = "Book", Author = null };
        var noDescription = Edition(work, "physical", "a", Base, "Book", null, new BookMetadata
        {
            Subtitle = "Early subtitle",
            Categories = "Early",
        });
        var source = Edition(work, "ebook", "b", Base.AddDays(1), "Book", null, new BookMetadata
        {
            Subtitle = "Source subtitle",
            Description = "Source description",
            Categories = "Source genre",
        });
        var later = Edition(work, "audiobook", "c", Base.AddDays(2), "Book", null, new BookMetadata
        {
            Subtitle = "Later subtitle",
            Categories = "source genre, Later",
        });

        var resolved = WorkDetails.Resolve(work, [later, noDescription, source]);

        resolved.SourceEdition!.Id.Should().Be(source.Id);
        resolved.Subtitle.Should().Be("Source subtitle",
            "every fallback comes from the same source edition");
        resolved.Description.Should().Be("Source description");
        resolved.Categories.Should().Be("Source genre, Early, Later",
            "source edition first, then the other editions in earliest-added order");
    }

    [Fact]
    public void A_work_value_wins_over_the_source_edition_and_own_categories_replace_the_union()
    {
        var work = new WorkModel
        {
            Title = "Book Title",
            Author = "Book Author",
            Subtitle = "Book subtitle",
            Description = "Book description",
            Categories = "Book genre",
            Series = "Book series",
            VolumeNumber = "9",
            FirstPublished = "1800",
        };
        var edition = Edition(work, "ebook", "1", Base, "Book Title", "Book Author", new BookMetadata
        {
            Subtitle = "Edition subtitle",
            Description = "Edition description",
            Categories = "Edition genre, Other",
            Series = "Edition series",
            VolumeNumber = "1",
            PublishedDate = "1999",
        });

        var resolved = WorkDetails.Resolve(work, [edition]);

        resolved.Title.Should().Be("Book Title");
        resolved.Author.Should().Be("Book Author");
        resolved.Subtitle.Should().Be("Book subtitle");
        resolved.Description.Should().Be("Book description");
        resolved.Categories.Should().Be("Book genre");
        resolved.Series.Should().Be("Book series");
        resolved.VolumeNumber.Should().Be("9");
        resolved.FirstPublished.Should().Be("1800");

        var dto = edition.ToDto(editions: [edition]);
        dto.Title.Should().Be("Book Title");
        dto.Author.Should().Be("Book Author");
        dto.EditionTitle.Should().BeNull();
        dto.EditionDescription.Should().Be("Edition description");
        dto.EditionSubtitle.Should().Be("Edition subtitle");
    }

    [Fact]
    public void Blank_work_values_fall_back_and_ties_are_broken_by_id_stably()
    {
        var work = new WorkModel
        {
            Title = "   ",
            Author = "",
            Subtitle = "  ",
            Description = "",
            Categories = " ",
            Series = "",
            VolumeNumber = " ",
            FirstPublished = "",
        };
        var first = Edition(work, "ebook", "a", Base, "Title A", "Author A",
            new BookMetadata
            {
                Subtitle = "Sub A",
                Description = "Description A",
                Categories = " Genre A ",
                Series = "Series A",
                VolumeNumber = "1",
                PublishedDate = "1901",
            });
        var second = Edition(work, "audiobook", "b", Base, "Title B", "Author B",
            new BookMetadata
            {
                Description = "Description B",
                Categories = "Genre B",
            });

        var resolved = WorkDetails.Resolve(work, [second, first]);

        resolved.SourceEdition!.Id.Should().Be(first.Id, "equal created dates order by id");
        resolved.Title.Should().Be("Title A");
        resolved.Author.Should().Be("Author A");
        resolved.Subtitle.Should().Be("Sub A");
        resolved.Description.Should().Be("Description A");
        resolved.Categories.Should().Be("Genre A, Genre B");
        resolved.Series.Should().Be("Series A");
        resolved.VolumeNumber.Should().Be("1");
        resolved.FirstPublished.Should().BeNull();
    }

    [Fact]
    public void No_editions_at_all_still_returns_the_works_values()
    {
        var work = new WorkModel
        {
            Title = "Alone",
            Author = "Someone",
            Description = "Work blurb",
            FirstPublished = "1850",
        };

        var resolved = WorkDetails.Resolve(work, []);

        resolved.Title.Should().Be("Alone");
        resolved.Author.Should().Be("Someone");
        resolved.Description.Should().Be("Work blurb");
        resolved.FirstPublished.Should().Be("1850");
        resolved.SourceEdition.Should().BeNull();
    }

    [Fact]
    public void Audiobook_manifest_uses_the_resolved_book_details_for_title_subtitle_author_and_description()
    {
        var work = new WorkModel
        {
            Title = "Book Title",
            Author = "Book Author",
            Subtitle = "Book subtitle",
            Description = "Book description",
        };
        var audio = (AudioBookModel)Edition(work, "audiobook", "1", Base, "Book Title", "Book Author",
            new BookMetadata
            {
                Subtitle = "Edition subtitle",
                Description = "Edition description",
                Publisher = "Edition Press",
                PublishedDate = "2001",
            });
        audio.Work = work;

        var bytes = AudiobookManifest.Write(
            audio,
            [new BookTrack(1, "track-0001.mp3", "audio/mpeg", 1000, 10, 0, null)],
            track => track.FileName,
            coverHref: null,
            coverType: null,
            editions: [audio]);

        using var manifest = JsonDocument.Parse(bytes);
        var metadata = manifest.RootElement.GetProperty("metadata");
        metadata.GetProperty("title").GetString().Should().Be("Book Title");
        metadata.GetProperty("subtitle").GetString().Should().Be("Book subtitle");
        metadata.GetProperty("author").GetString().Should().Be("Book Author");
        metadata.GetProperty("description").GetString().Should().Be("Book description");
        metadata.GetProperty("publisher").GetString().Should().Be("Edition Press",
            "publisher stays an edition fact");
        metadata.GetProperty("published").GetString().Should().Be("2001",
            "published date stays an edition fact");
    }

    private static BookModel Edition(
        WorkModel work,
        string type,
        string idSuffix,
        DateTime createdAt,
        string title,
        string? author,
        BookMetadata metadata)
    {
        BookModel book = type switch
        {
            "ebook" => new EBookModel(),
            "audiobook" => new AudioBookModel(),
            _ => new PhysicalBookModel(),
        };
        book.Id = Guid.Parse($"00000000-0000-0000-0000-{idSuffix.PadLeft(12, '0')}");
        book.Work = work;
        book.WorkId = work.Id;
        book.Title = title;
        book.Author = author;
        book.CreatedAt = createdAt;
        book.Metadata = metadata;
        return book;
    }
}
