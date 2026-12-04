# Self-hosted fonts

Requirement 13.6: Latin, Gujarati and Devanagari fonts are served from this repository, split by `unicode-range`, with no third-party network request.

| Script     | Family                        | Source package                                     | Version | Licence     |
| ---------- | ----------------------------- | -------------------------------------------------- | ------- | ----------- |
| Latin      | Noto Sans (400, 700)          | `@fontsource/noto-sans` (latin subset)             | 5.3.0   | SIL OFL 1.1 |
| Devanagari | Noto Sans (400, 700)          | `@fontsource/noto-sans` (devanagari subset)        | 5.3.0   | SIL OFL 1.1 |
| Gujarati   | Noto Sans Gujarati (400, 700) | `@fontsource/noto-sans-gujarati` (gujarati subset) | 5.3.0   | SIL OFL 1.1 |

The woff2 files in `files/` were copied unmodified from the npm packages above. The unicode-range values come from the same packages. Licence texts: `LICENSE-noto-sans.txt` and `LICENSE-noto-sans-gujarati.txt`. Upstream: https://github.com/notofonts.

Use the stack `'Noto Sans', 'Noto Sans Gujarati', sans-serif`. The browser downloads a face only when the page contains characters in its range, so Gujarati and Devanagari files load only for those locales.
