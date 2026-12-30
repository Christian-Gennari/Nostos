using FluentAssertions;
using Nostos.Backend.Services.Discover;
using Xunit;

namespace Nostos.Backend.Tests.Services.Discover;

public sealed class BookCitationExtractorTests
{
    [Theory]
    [InlineData(
        "See Hannah Arendt, The Human Condition (Chicago: University of Chicago Press, 1958), pp. 7–21.",
        "Hannah Arendt", "The Human Condition", "1958")]
    [InlineData(
        "12 Cf. Robert Nozick, Anarchy, State and Utopia (Oxford: Blackwell, 1974), ch. 7.",
        "Robert Nozick", "Anarchy, State and Utopia", "1974")]
    [InlineData(
        "MacIntyre, Alasdair, After Virtue: A Study in Moral Theory, 2nd ed. (London: Duckworth, 1985)",
        "Alasdair MacIntyre", "After Virtue: A Study in Moral Theory", "1985")]
    [InlineData(
        "Hans-Georg Gadamer, Truth and Method, trans. Joel Weinsheimer (New York: Crossroad, 1989).",
        "Hans-Georg Gadamer", "Truth and Method", "1989")]
    [InlineData(
        "Parfit, Derek. 1984. Reasons and Persons. Oxford: Clarendon Press.",
        "Derek Parfit", "Reasons and Persons", "1984")]
    [InlineData(
        "Sontag, Susan. On Photography. New York: Farrar, Straus and Giroux, 1977.",
        "Susan Sontag", "On Photography", "1977")]
    [InlineData(
        "the Antichrist See Walter Kaufmann, Nietzsche: Philosopher, Psychologist, Antichrist (Princeton: Princeton University Press, 1974).",
        "Walter Kaufmann", "Nietzsche: Philosopher, Psychologist, Antichrist", "1974")]
    [InlineData(
        "Carolyn See, Making a Literary Life (New York: Random House, 2002).",
        "Carolyn See", "Making a Literary Life", "2002")]
    public void Finds_a_book_in_each_common_reference_style(string text, string author, string title, string year)
    {
        var book = BookCitationExtractor.Extract(text).Should().ContainSingle().Subject;

        book.Author.Should().Be(author);
        book.Title.Should().Be(title);
        book.Year.Should().Be(year);
    }

    [Theory]
    [InlineData("Isaiah Berlin, ‘Two Concepts of Liberty’, in Four Essays (Oxford: Oxford University Press, 1969)")]
    [InlineData("John Rawls, Journal of Philosophy, vol. 64 (New York: Columbia, 1967)")]
    [InlineData("Consciousness has been discussed at length (Smith, 1999) and it was a warm day in Paris.")]
    [InlineData("H. SidgwickSchneewind, The Methods ofEthics (London: Macmillan, 1907)")]
    [InlineData("David Chalmers, D. J. Chalmers (New York: Oxford University Press, 1996)")]
    [InlineData("")]
    public void Leaves_out_articles_journals_and_garbled_text(string text) =>
        BookCitationExtractor.Extract(text).Should().BeEmpty();

    [Fact]
    public void One_book_has_one_key_however_it_is_cited()
    {
        var keys = new[]
        {
            BookCitationExtractor.KeyFor("Alasdair MacIntyre", "After Virtue: A Study in Moral Theory"),
            BookCitationExtractor.KeyFor("MacIntyre, A.", "After virtue"),
            BookCitationExtractor.KeyFor("A. MacIntyre and Someone Else", "AFTER VIRTUE"),
        };

        keys.Should().OnlyContain(key => key == "macintyre|after virtue");
        BookCitationExtractor.KeyFor("Simone de Beauvoir", "The Second Sex").Should().Be("beauvoir|second sex");
        BookCitationExtractor.KeyFor("Émile Zola", "L’Œuvre").Should().NotBeNull();
        BookCitationExtractor.KeyFor(null, "Untitled").Should().BeNull();
    }

    [Fact]
    public void Reads_the_way_a_reader_names_a_book_in_a_note()
    {
        var book = BookCitationExtractor
            .ExtractMentions("Sontag makes a similar point in On Photography (1977): the camera turns you into a spectator.")
            .Should().ContainSingle().Subject;

        book.Key.Should().Be("sontag|on photography");
        book.Year.Should().Be("1977");
    }

    [Fact]
    public void A_page_of_noise_does_not_hang()
    {
        var noise = string.Concat(Enumerable.Repeat("Anna Maria Von Den Berg, Title And More, ", 200)) + "(London: Routledge, 1999)";
        Action act = () => BookCitationExtractor.Extract(noise);
        act.ExecutionTime().Should().BeLessThan(TimeSpan.FromSeconds(3));
    }
}
