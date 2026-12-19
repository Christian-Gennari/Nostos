using FluentAssertions;
using Nostos.Backend.Services.Notes;
using Nostos.Backend.Tests.Support;
using Xunit;

namespace Nostos.Backend.Tests.Services.Notes;

/// <summary>Issue #1952: a chapter is named only when the contents decide it.</summary>
public sealed class EpubChaptersTests
{
    // body is step /4; its children are /2, /4, /6…
    private const string TwoChapters =
        "<p>tail of the last</p><h1 id=\"one\">One</h1><p>a</p><div><h1 id=\"two\">Two</h1><p>b</p></div><p>c</p>";

    private static EpubChapters Read(string contents, params (string Name, string Body)[] files)
    {
        using var epub = new MemoryStream(TestEpub.Build(files, contents));
        return EpubChapters.Read(epub);
    }

    private static string Item(string href, string title, string children = "") =>
        $"<li><a href=\"{href}\">{title}</a>{(children.Length > 0 ? $"<ol>{children}</ol>" : "")}</li>";

    [Theory]
    [InlineData("epubcfi(/6/4!/4/2/1:3)", "Preface")] // before the file's first heading: the chapter runs on
    [InlineData("epubcfi(/6/4!/4/4[one]/1:0)", "One")] // the heading itself
    [InlineData("epubcfi(/6/4!/4/6,/1:0,/1:1)", "One")]
    [InlineData("epubcfi(/6/4!/4/8/2[two]/1:0)", "Two")]
    [InlineData("epubcfi(/6/4!/4/8/4/1:0)", "Two")]
    [InlineData("epubcfi(/6/4[x^]y]!/4/10/1:0)", "Two")]
    [InlineData("epubcfi(/6/6!/4/2/1:0)", "Two")] // a file the contents do not name
    public void Chapters_that_share_a_file_are_told_apart_by_where_they_start(string cfi, string chapter)
    {
        var chapters = Read(
            Item("p.xhtml", "Preface") + Item("c.xhtml#one", "One") + Item("c.xhtml#two", "Two"),
            ("p.xhtml", "<p>p</p>"), ("c.xhtml", TwoChapters), ("more.xhtml", "<p>m</p>"));

        chapters.At(cfi).Should().Be(chapter);
    }

    [Fact]
    public void A_heading_inside_a_chapter_is_cited_as_the_chapter_the_Studio_names()
    {
        var chapters = Read(
            Item("c.xhtml", "Chapter", Item("c.xhtml#one", "One") + Item("c.xhtml#two", "Two")),
            ("c.xhtml", TwoChapters));

        chapters.At("epubcfi(/6/2!/4/10/1:0)").Should().Be("Chapter");
    }

    [Fact]
    public void Contents_that_do_not_decide_the_chapter_name_none()
    {
        // The named element is not in the file.
        var lost = Read(Item("c.xhtml#gone", "One"), ("c.xhtml", TwoChapters), ("d.xhtml", "<p>d</p>"));
        lost.At("epubcfi(/6/2!/4/6/1:0)").Should().BeNull();
        lost.At("epubcfi(/6/4!/4/2/1:0)").Should().BeNull("what runs on into the next file is not known either");

        // Every chapter points at the top of one file.
        var flat = Read(Item("c.xhtml", "One") + Item("c.xhtml", "Two"), ("c.xhtml", TwoChapters));
        flat.At("epubcfi(/6/2!/4/6/1:0)").Should().BeNull();

        // No contents, and a place before the first chapter.
        Read("", ("c.xhtml", TwoChapters)).At("epubcfi(/6/2!/4/6/1:0)").Should().BeNull();
        Read(Item("c.xhtml#one", "One"), ("c.xhtml", TwoChapters)).At("epubcfi(/6/2!/4/2/1:0)").Should().BeNull();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("not a cfi")]
    [InlineData("epubcfi(/6/2)")]
    [InlineData("epubcfi(/6/3!/4/2/1:0)")]
    [InlineData("epubcfi(/6/0!/4/2/1:0)")]
    [InlineData("epubcfi(/6/99!/4/2/1:0)")]
    [InlineData("epubcfi(/6/99999999999!/4/2/1:0)")]
    [InlineData("{\"pageNumber\":1}")]
    public void A_place_that_is_not_in_the_book_has_no_chapter(string? cfi) =>
        Read(Item("c.xhtml", "One"), ("c.xhtml", TwoChapters)).At(cfi).Should().BeNull();

    [Fact]
    public void A_file_that_is_not_an_epub_has_no_chapters()
    {
        using var junk = new MemoryStream([1, 2, 3]);
        EpubChapters.Read(junk).At("epubcfi(/6/2!/4/2/1:0)").Should().BeNull();
    }
}
