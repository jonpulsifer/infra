# pulsifer.ca

The personal website at https://pulsifer.ca: a Hugo site styled with Tailwind
CSS v4. See [pulsifer.ca](https://docs.kthx.dev/apps/pulsifer-ca/).

## Run

Run these tasks in this directory. mise installs the pinned `hugo`,
`tailwindcss`, `pandoc` and `typst` on first use.

```bash
mise reshim
mise run serve       # compile the CSS and the CV, then serve on http://localhost:1313
mise run css-watch   # in a second shell, when you edit styles
mise run build       # the production build, into public/
mise run cv          # content/cv.md to static/cv.pdf
```

The Tailwind CLI compiles `css/main.css` into `assets/css/built.css`, which git
ignores. `mise run cv` needs curl, sha256sum and unzip to fetch and verify the
font archives. The layouts are in `themes/wip/`.

## Deploy

`.github/workflows/pulsifer-ca.yml` runs `mise run build` and, on `main`,
publishes `public/` to GitHub Pages.
