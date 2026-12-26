using System.Collections.Frozen;

namespace Nostos.Product.Services.Ai;

/// <summary>
/// Turns a free-form language hint into the ISO-639-1 code Whisper accepts.
/// </summary>
/// <remarks>
/// <para>
/// Read-along sync passes the book's own metadata language, which arrives as
/// whatever the EPUB or audiobook declared: <c>en-GB</c>, <c>eng</c>,
/// <c>English</c>, <c>de_DE</c>. Groq's Whisper endpoint rejects anything but
/// a bare code it knows with HTTP 400, which failed the whole sync job.
/// </para>
/// <para>
/// The language is only a hint: Whisper detects the language itself when it
/// is absent. So an unrecognised value is dropped instead of sent, and a
/// request never fails because of it. The lookup is table-driven on purpose;
/// <c>CultureInfo</c> is unavailable when the host runs with invariant
/// globalization.
/// </para>
/// </remarks>
public static class WhisperLanguageHint
{
    // Whisper's own language set (openai/whisper tokenizer.LANGUAGES).
    private static readonly FrozenSet<string> Supported = new[]
    {
        "af", "am", "ar", "as", "az", "ba", "be", "bg", "bn", "bo", "br", "bs", "ca", "cs",
        "cy", "da", "de", "el", "en", "es", "et", "eu", "fa", "fi", "fo", "fr", "gl", "gu",
        "ha", "haw", "he", "hi", "hr", "ht", "hu", "hy", "id", "is", "it", "ja", "jw", "ka",
        "kk", "km", "kn", "ko", "la", "lb", "ln", "lo", "lt", "lv", "mg", "mi", "mk", "ml",
        "mn", "mr", "ms", "mt", "my", "ne", "nl", "nn", "no", "oc", "pa", "pl", "ps", "pt",
        "ro", "ru", "sa", "sd", "si", "sk", "sl", "sn", "so", "sq", "sr", "su", "sv", "sw",
        "ta", "te", "tg", "th", "tk", "tl", "tr", "tt", "uk", "ur", "uz", "vi", "yi", "yo",
        "yue", "zh",
    }.ToFrozenSet(StringComparer.Ordinal);

    // Deprecated or alternative two-letter codes, ISO-639-2/B, ISO-639-2/T and
    // ISO-639-3 codes for the supported languages, and English and endonym names
    // as books commonly write them.
    private static readonly FrozenDictionary<string, string> Aliases = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["iw"] = "he", ["in"] = "id", ["ji"] = "yi", ["jv"] = "jw", ["nb"] = "no",
        ["afr"] = "af", ["amh"] = "am", ["ara"] = "ar", ["asm"] = "as", ["aze"] = "az",
        ["bak"] = "ba", ["bel"] = "be", ["bul"] = "bg", ["ben"] = "bn", ["bod"] = "bo",
        ["tib"] = "bo", ["bre"] = "br", ["bos"] = "bs", ["cat"] = "ca", ["ces"] = "cs",
        ["cze"] = "cs", ["cym"] = "cy", ["wel"] = "cy", ["dan"] = "da", ["deu"] = "de",
        ["ger"] = "de", ["ell"] = "el", ["gre"] = "el", ["eng"] = "en", ["spa"] = "es",
        ["est"] = "et", ["eus"] = "eu", ["baq"] = "eu", ["fas"] = "fa", ["per"] = "fa",
        ["fin"] = "fi", ["fao"] = "fo", ["fra"] = "fr", ["fre"] = "fr", ["glg"] = "gl",
        ["guj"] = "gu", ["hau"] = "ha", ["heb"] = "he", ["hin"] = "hi", ["hrv"] = "hr",
        ["hat"] = "ht", ["hun"] = "hu", ["hye"] = "hy", ["arm"] = "hy", ["ind"] = "id",
        ["isl"] = "is", ["ice"] = "is", ["ita"] = "it", ["jpn"] = "ja", ["jav"] = "jw",
        ["kat"] = "ka", ["geo"] = "ka", ["kaz"] = "kk", ["khm"] = "km", ["kan"] = "kn",
        ["kor"] = "ko", ["lat"] = "la", ["ltz"] = "lb", ["lin"] = "ln", ["lao"] = "lo",
        ["lit"] = "lt", ["lav"] = "lv", ["mlg"] = "mg", ["mri"] = "mi", ["mao"] = "mi",
        ["mkd"] = "mk", ["mac"] = "mk", ["mal"] = "ml", ["mon"] = "mn", ["mar"] = "mr",
        ["msa"] = "ms", ["may"] = "ms", ["mlt"] = "mt", ["mya"] = "my", ["bur"] = "my",
        ["nep"] = "ne", ["nld"] = "nl", ["dut"] = "nl", ["nno"] = "nn", ["nor"] = "no",
        ["nob"] = "no", ["oci"] = "oc", ["pan"] = "pa", ["pol"] = "pl", ["pus"] = "ps",
        ["por"] = "pt", ["ron"] = "ro", ["rum"] = "ro", ["rus"] = "ru", ["san"] = "sa",
        ["snd"] = "sd", ["sin"] = "si", ["slk"] = "sk", ["slo"] = "sk", ["slv"] = "sl",
        ["sna"] = "sn", ["som"] = "so", ["sqi"] = "sq", ["alb"] = "sq", ["srp"] = "sr",
        ["sun"] = "su", ["swe"] = "sv", ["swa"] = "sw", ["tam"] = "ta", ["tel"] = "te",
        ["tgk"] = "tg", ["tha"] = "th", ["tuk"] = "tk", ["tgl"] = "tl", ["fil"] = "tl",
        ["tur"] = "tr", ["tat"] = "tt", ["ukr"] = "uk", ["urd"] = "ur", ["uzb"] = "uz",
        ["vie"] = "vi", ["yid"] = "yi", ["yor"] = "yo", ["zho"] = "zh", ["chi"] = "zh",
        ["cmn"] = "zh",

        ["afrikaans"] = "af", ["amharic"] = "am", ["arabic"] = "ar", ["assamese"] = "as",
        ["azerbaijani"] = "az", ["bashkir"] = "ba", ["belarusian"] = "be", ["bulgarian"] = "bg",
        ["bengali"] = "bn", ["bangla"] = "bn", ["tibetan"] = "bo", ["breton"] = "br",
        ["bosnian"] = "bs", ["catalan"] = "ca", ["valencian"] = "ca", ["czech"] = "cs",
        ["welsh"] = "cy", ["danish"] = "da", ["german"] = "de", ["greek"] = "el",
        ["english"] = "en", ["spanish"] = "es", ["castilian"] = "es", ["estonian"] = "et",
        ["basque"] = "eu", ["persian"] = "fa", ["farsi"] = "fa", ["finnish"] = "fi",
        ["faroese"] = "fo", ["french"] = "fr", ["galician"] = "gl", ["gujarati"] = "gu",
        ["hausa"] = "ha", ["hawaiian"] = "haw", ["hebrew"] = "he", ["hindi"] = "hi",
        ["croatian"] = "hr", ["haitian"] = "ht", ["haitian creole"] = "ht", ["hungarian"] = "hu",
        ["armenian"] = "hy", ["indonesian"] = "id", ["icelandic"] = "is", ["italian"] = "it",
        ["japanese"] = "ja", ["javanese"] = "jw", ["georgian"] = "ka", ["kazakh"] = "kk",
        ["khmer"] = "km", ["kannada"] = "kn", ["korean"] = "ko", ["latin"] = "la",
        ["luxembourgish"] = "lb", ["letzeburgesch"] = "lb", ["lingala"] = "ln", ["lao"] = "lo",
        ["lithuanian"] = "lt", ["latvian"] = "lv", ["malagasy"] = "mg", ["maori"] = "mi",
        ["macedonian"] = "mk", ["malayalam"] = "ml", ["mongolian"] = "mn", ["marathi"] = "mr",
        ["malay"] = "ms", ["maltese"] = "mt", ["burmese"] = "my", ["myanmar"] = "my",
        ["nepali"] = "ne", ["dutch"] = "nl", ["flemish"] = "nl", ["nynorsk"] = "nn",
        ["norwegian nynorsk"] = "nn", ["norwegian"] = "no", ["norwegian bokmal"] = "no",
        ["norwegian bokmål"] = "no", ["bokmal"] = "no", ["bokmål"] = "no", ["occitan"] = "oc",
        ["punjabi"] = "pa", ["panjabi"] = "pa", ["polish"] = "pl", ["pashto"] = "ps",
        ["pushto"] = "ps", ["portuguese"] = "pt", ["romanian"] = "ro", ["moldavian"] = "ro",
        ["moldovan"] = "ro", ["russian"] = "ru", ["sanskrit"] = "sa", ["sindhi"] = "sd",
        ["sinhala"] = "si", ["sinhalese"] = "si", ["slovak"] = "sk", ["slovenian"] = "sl",
        ["slovene"] = "sl", ["shona"] = "sn", ["somali"] = "so", ["albanian"] = "sq",
        ["serbian"] = "sr", ["sundanese"] = "su", ["swedish"] = "sv", ["swahili"] = "sw",
        ["tamil"] = "ta", ["telugu"] = "te", ["tajik"] = "tg", ["thai"] = "th",
        ["turkmen"] = "tk", ["tagalog"] = "tl", ["filipino"] = "tl", ["turkish"] = "tr",
        ["tatar"] = "tt", ["ukrainian"] = "uk", ["urdu"] = "ur", ["uzbek"] = "uz",
        ["vietnamese"] = "vi", ["yiddish"] = "yi", ["yoruba"] = "yo", ["cantonese"] = "yue",
        ["chinese"] = "zh", ["mandarin"] = "zh",

        ["deutsch"] = "de", ["français"] = "fr", ["francais"] = "fr", ["español"] = "es",
        ["espanol"] = "es", ["italiano"] = "it", ["português"] = "pt", ["portugues"] = "pt",
        ["nederlands"] = "nl", ["svenska"] = "sv", ["dansk"] = "da", ["norsk"] = "no",
        ["suomi"] = "fi", ["polski"] = "pl", ["русский"] = "ru", ["latina"] = "la",
    }.ToFrozenDictionary(StringComparer.Ordinal);

    /// <summary>
    /// Returns the Whisper language code for <paramref name="hint"/>, or
    /// <see langword="null"/> when the hint is empty or not a language Whisper
    /// knows (the caller then omits the field and Whisper detects it).
    /// </summary>
    public static string? Normalize(string? hint)
    {
        if (string.IsNullOrWhiteSpace(hint))
            return null;

        var value = hint.Trim().ToLowerInvariant();

        // Several declared languages ("en, la"): the first is the primary one.
        var listEnd = value.IndexOfAny([',', ';', '/']);
        if (listEnd > 0)
            value = value[..listEnd].Trim();

        if (TryResolve(value, out var whole))
            return whole;

        // BCP-47 / POSIX locale: the primary subtag carries the language
        // ("en-GB", "pt_BR", "zh-Hant-TW", "en_US.UTF-8").
        var subtagEnd = value.IndexOfAny(['-', '_', '.', '@']);
        if (subtagEnd > 0 && TryResolve(value[..subtagEnd], out var primary))
            return primary;

        // "English (United Kingdom)"
        var qualifier = value.IndexOf('(');
        if (qualifier > 0 && TryResolve(value[..qualifier].Trim(), out var named))
            return named;

        return null;
    }

    private static bool TryResolve(string candidate, out string code)
    {
        if (Supported.Contains(candidate))
        {
            code = candidate;
            return true;
        }

        if (Aliases.TryGetValue(candidate, out var alias))
        {
            code = alias;
            return true;
        }

        code = string.Empty;
        return false;
    }
}
