using FluentAssertions;
using Nostos.Backend.Services.Discover;
using Xunit;

namespace Nostos.Backend.Tests.Services.Discover;

public sealed class DiscoverPassagesTests
{
    private const string Title = "The Human Condition";
    private const string Author = "Hannah Arendt";

    [Fact]
    public void Returns_the_whole_sentence_that_names_the_book()
    {
        var passage = DiscoverPassages.Find(
            "Work matters. Towards the end of The Human\nCondition, Arendt remarks that labour destroys other capa- cities. Then he goes on.",
            Title, Author);

        passage!.Text.Should().Be("Towards the end of The Human Condition, Arendt remarks that labour destroys other capacities.");
        passage.IsReference.Should().BeFalse();
    }

    [Theory]
    [InlineData("See H. Arendt, The Human Condition (Chicago: University of Chicago Press, 1958), pp. 7–21.")]
    [InlineData("Arendt, H. (1958). The Human Condition. Chicago: University of Chicago Press.")]
    [InlineData("Arendt, H. (1998). The Human Condition: A Study of the Central Dilemmas Facing Modern Man.")]
    [InlineData("Hannah Arendt, The Human Condition")]
    public void Tells_a_reference_from_something_said(string text) =>
        DiscoverPassages.Find(text, Title, Author)!.IsReference.Should().BeTrue();

    [Fact]
    public void Needs_the_author_nearby_so_a_common_phrase_does_not_count() =>
        DiscoverPassages.Find("Suffering is part of The Human Condition, as every novelist knows.", Title, Author)
            .Should().BeNull();

    [Fact]
    public void Lists_of_books_are_recognised_by_their_chapter()
    {
        DiscoverPassages.IsListing(["Further Reading"]).Should().BeTrue();
        DiscoverPassages.IsListing(["Working a Job"]).Should().BeFalse();
    }
}
