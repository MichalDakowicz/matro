# Release sources for Matro Downloads

## Provider choice

| Use | Start with | Coverage and trade-offs |
| --- | --- | --- |
| Movies | Existing YTS catalog, plus optional Prowlarr with a general indexer such as 1337x | The built-in movie catalog keeps the setup simple. A general indexer can add different encodes and releases. Check coverage for the titles and languages you watch. |
| Polish films | Polish Torrent (API) or PolishTracker (API) through Prowlarr | Both are private trackers. Add and test an indexer with your account in Prowlarr, then connect Prowlarr to Matro using `MATRO_PROWLARR_URL` and `MATRO_PROWLARR_API_KEY`. Under **Downloads → Movies**, search for the original title, such as *Dzień świra*. Matro searches Prowlarr with both the accented title and `Dzien swira` and merges duplicate releases. Live title availability depends on the connected trackers. |
| Shows | TVmaze title lookup, The RarBg for verified season packs, and EZTV for episodes | The RarBg returns magnets for IMDb and season queries. Matro matches the file list to TVmaze's episode numbers. Configured Prowlarr indexers can expand coverage. |
| Anime | The RarBg for verified season packs, plus Nyaa.si and optional Prowlarr for release discovery | Nyaa specializes in East Asian media. Its structured feed includes info hashes and seed counts. Matro uses TVmaze to verify the season, including absolute episode numbering when the mapping is available. |
| General integration | Prowlarr, with Jackett as a self-hosted alternative to evaluate | Prowlarr offers a JSON search endpoint, source health and support for Torznab feeds and Cardigann definitions. Jackett also normalizes indexers to Torznab. A maintained adapter or published feed avoids adding site-specific HTML parsers to Matro. |

These recommendations are based on the providers' documented interfaces and coverage. On 2026-11-18 a read-only listing check from the development machine returned HTTP 200 from Nyaa RSS and EZTV JSON. The previous YTS host redirected to `yts.pw`, which returned the JSON listing directly. Availability, seed counts, and latency vary from the host running Matro. Rank a bounded batch of listings by reported seeds. A missing count stays unknown, and a newer observation can change the order. Compare providers using the same set of titles, including older shows, season packs, and anime searched under English and original titles. Record unique matching releases, reported seeds, response time, and failures.

[Prowlarr search API](https://wiki.servarr.com/en/prowlarr/search) · [Supported indexers](https://github.com/Servarr/Wiki/blob/master/prowlarr/supported-indexers.md) · [Jackett](https://github.com/Jackett/Jackett) · [EZTV API](https://eztvx.to/api/) · [Nyaa RSS implementation](https://github.com/nyaadevs/nyaa/blob/master/nyaa/templates/rss.xml) · [Anime Tosho shutdown notice](https://animetosho.org/)

### Listing sample

These are the rows returned by one request per query on 2026-11-18. The counts describe the sampled response, including any repeated or loosely matched release. They vary with query, endpoint limit, and time.

| Source | Query | Release rows | Highest reported seeds |
| --- | --- | --- | --- |
| YTS | Arrival (2016) | 3 | 100 |
| EZTV | Severance (IMDb ID) | 20 | 343 |
| Nyaa RSS | Frieren | 75 | 209 |
| Nyaa RSS | Sousou no Frieren | 75 | 376 |
| Nyaa RSS | 葬送のフリーレン | 56 | 75 |

## Title matches and release details

Use a known TMDB ID or map a known IMDb ID first. Without an ID, match the title and year within the right media type and keep uncertain matches unlinked. Film and TV searches include alternative titles. Use Matro's existing artwork cache and credential setup. Load richer details and season information when the user opens a title preview.

Anime releases can use absolute episode numbers, season and episode numbers, or a batch range. Show numbering as supplied when the mapping is uncertain. Explicit release tags can indicate possible audio or subtitle choices. Verify the tracks and language tags with Matro's existing media probe once the file is available.

[TMDB find by external ID](https://developer.themoviedb.org/reference/find-by-id) · [Movie and TV search](https://developer.themoviedb.org/docs/search-and-query-for-details) · [TMDB image configuration](https://developer.themoviedb.org/docs/image-basics) · [Sonarr anime numbering reference](https://wiki.servarr.com/sonarr/faq) · [FFprobe stream metadata](https://ffmpeg.org/ffprobe.html)
