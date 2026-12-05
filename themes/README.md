# Themes

Each `*.yaml` file here is a [base16](https://github.com/tinted-theming/schemes/tree/spec-0.11/base16)
scheme and becomes a terminal theme named after the file (`theme nord`).

To add one, copy a scheme into this folder and rebuild:

```sh
curl -o themes/ayu-dark.yaml \
  https://raw.githubusercontent.com/tinted-theming/schemes/spec-0.11/base16/ayu-dark.yaml
pnpm build
```

The build fails if a scheme lacks a name, a variant or any of `base00`–`base0F`.

How palette entries are used is set in `app/styles.css`. Secondary text is blended from
`base05` and `base00`, because `base03` and `base04` are hard to read in several schemes.

`editactf.yaml` is the default. The other schemes are unmodified copies from
tinted-theming/schemes, under `LICENSE.tinted-theming`.
