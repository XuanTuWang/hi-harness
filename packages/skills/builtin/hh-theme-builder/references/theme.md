# Theme format v1

Use the keys in [the example](../examples/theme.json). Keep kind as "theme", contractVersion as 1, a numeric three-part version and a name of 1–64 characters. Start the ID with a lowercase letter, then use lowercase letters, digits or hyphens, at most 64 characters total. Import rejects duplicate IDs. Remove stale translated names when renaming a copy.

- Each of light and dark can set colors and backgrounds independently. Colors use #RRGGBB or #RRGGBBAA. Supported color keys are background, foreground, sidebar, accent, userBubble, assistantBubble, border and muted. Omit unused fields to inherit defaults.
- In either mode, set backgrounds.chat, backgrounds.sidebar or backgrounds.window. Each takes an image, optional opacity (0–1), blur (0–20), fit (cover or contain) and position (center, left, right, top or bottom). Use a single animated WebP or GIF as the image for a moving wallpaper. Make the first frame usable as a still for reduced motion.
- Optional root fields include preview (image path, aim below 32 KiB), shape (messageRadius and controlRadius 0–40, shadow soft or none), typography (family system-ui, serif or monospace, size 12–22, lineHeight 1.25–2), and decorations.chatBottomRight (image, width 20–240, opacity 0–1).
- Example inside light, alongside colors.

```json
{
  "backgrounds": {
    "chat": {
      "image": "assets/shore.webp",
      "opacity": 0.75,
      "fit": "cover"
    }
  }
}
```

Use a ZIP with theme.json at the root (UTF-8, ≤64 KiB) and only referenced files under assets/. Use up to eight distinct local images. Filenames use 1–80 ASCII letters, digits, hyphens or underscores and a lowercase png, jpg, jpeg, webp or gif extension. Keep each side ≤8192 pixels and area ≤16,777,216 pixels. Keep total size below 16 MiB. Avoid unnecessary animation, large blur and duplicated images. No code, remote URLs, directory entries or wrapper folder.
