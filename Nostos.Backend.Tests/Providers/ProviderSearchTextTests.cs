using FluentAssertions;
using Nostos.Backend.Providers.Discovery;
using Xunit;

namespace Nostos.Backend.Tests.Providers;

public sealed class ProviderSearchTextTests
{
    [Theory]
    [InlineData("Short Stories by Fyodor Dostoyevsky", "Short Stories", "Fyodor Dostoyevsky", "Short Stories Fyodor Dostoyevsky")]
    [InlineData("  The  Time Machine BY H. G. Wells ", "Time Machine", "H. G. Wells", "Time Machine H G Wells")]
    [InlineData("Stand by Me by Judy Blume", "Stand by Me", "Judy Blume", "Stand Me Judy Blume")]
    [InlineData("By the Shores of Silver Lake", "By the Shores of Silver Lake", null, "Shores of Silver Lake")]
    [InlineData("White Nights & Other Stories", "White Nights & Other Stories", null, "White Nights Other Stories")]
    [InlineData("stories, dostoyevsky by", "stories, dostoyevsky by", null, "stories dostoyevsky")]
    public void Parse_SplitsTitleAuthorAndRequiredWords(string query, string title, string? author, string terms)
    {
        var text = ProviderSearchText.Parse(query);

        text.Title.Should().Be(title);
        text.Author.Should().Be(author);
        string.Join(' ', text.Terms).Should().Be(terms);
    }

    [Theory]
    [InlineData("the", "the")]
    [InlineData("%", "%")]
    public void Parse_KeepsWhatWasTyped_WhenNothingElseIsLeft(string query, string term) =>
        ProviderSearchText.Parse(query).Terms.Should().Equal(term);

    [Fact]
    public void Select_RanksTheNamedTitleFirst_AndAllowsAnotherSpellingOnlyAsAFallback()
    {
        (string Title, string Author)[] books =
        [
            ("Best Short Stories", "Fyodor Dostoyevsky"),
            ("White Nights, and Other Short Stories", "Fyodor Dostoyevsky"),
            ("Short Stories", "Fyodor Dostoyevsky"),
            ("Short Stories", "Mark Twain"),
        ];

        foreach (var query in new[] { "Short Stories by Dostoyevsky", "short stories dostoevsky" })
        {
            var found = ProviderSearchText.Parse(query).Select(books, book => book.Title, book => book.Author);

            found.Should().HaveCount(3);
            found.Should().OnlyContain(book => book.Author == "Fyodor Dostoyevsky");
        }

        ProviderSearchText.Parse("Short Stories by Dostoyevsky")
            .Select(books, book => book.Title, book => book.Author)[0]
            .Title.Should().Be("Short Stories");
    }
}
