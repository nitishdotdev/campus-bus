# CampusBus logo

The square vector in `client/public/brand/campusbus-logo.svg` is the source for the logo and shipped icon sizes. It traces the approved **Friendly Yellow Bus Icon** attachment: front-facing yellow body, dark rounded outline, blue windshield reflections, white headlights, and smile. The mark has a transparent background. `favicon.svg` is its canonical browser-path copy; edit the main source and regenerate both rather than editing a favicon independently.

`CampusBusLogo` uses the SVG for identity only. Bus tracking, transport controls, campus illustrations, and map markers retain their separate functional artwork. Plain-text email remains available without externally loaded images. The migration does not change the deployment domain, sign-in behavior, or access rules.

Regenerate with Inkscape and ImageMagick from the repository root:

```sh
sh docs/branding/export.sh
```

The script renders the vector once, derives small PNG sizes and a multi-size ICO, and assembles the social card from the approved vector and `social-layout.svg`. CSS and metadata reuse the same: no remote image hosts or browser runtime image processing.

## Visual evidence

Captured at matching viewports using a local Chromium 158 session. The before images use the target branch base; the after images show this change. These captures cover anonymous public and login pages, not production accounts.

- Desktop, 1440×900: [before](screenshots/desktop-home-before.webp) · [after](screenshots/desktop-home-after.webp)
- Tablet, 768×900: [after](screenshots/tablet-home-after.webp)
- Mobile, 390×844: [before](screenshots/mobile-login-before.webp) · [after](screenshots/mobile-login-after.webp)

## GitHub social preview

`github-social-preview.png` (1280 × 640) is the repository social card. It is generated from `github-social-preview.svg`, which embeds the approved logo inline so that renderers which do not resolve external images still show it. Regenerate with:

```sh
rsvg-convert -w 1280 -h 640 docs/branding/github-social-preview.svg -o docs/branding/github-social-preview.png
```

GitHub accepts the social preview only through the repository settings page. The repository owner uploads the PNG at **Settings → General → Social preview**. See the pull request description for the exact steps.
