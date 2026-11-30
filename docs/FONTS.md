# Interface fonts

BranchBench2 bundles the self-hosted Latin subsets of Fira Sans (weights 400, 500, and 600) and Fira Sans Condensed (weights 400 and 600).
`leaderboard/styles.css` loads Fira Sans at weights 400, 500, and 600 for all interface text, including headings, column heads, status words, body copy, and tables. The two Fira Sans Condensed files are bundled in site builds (`leaderboard/site.py`) for compatibility but are not currently loaded by any stylesheet. Data cells use tabular figures. Code uses the system monospace stack.

The fonts use the SIL Open Font License. Published builds include `FiraSans-OFL.txt` beside the fonts. One license covers both families.
The Google Fonts CSS API supplied these assets on 13 November 2026.

- [Font source](https://fonts.googleapis.com/css2?family=Fira+Sans:wght@400;500;600&family=Fira+Sans+Condensed:wght@400;600&display=swap)
- [License source](https://github.com/google/fonts/blob/main/ofl/firasans/OFL.txt)
