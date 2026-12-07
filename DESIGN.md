# Nimbase design

## Principles

1. Remove before adding. Every element helps someone understand, decide or act.
2. Neutral first. Cool greys carry the interface, and the primary action is ink.
3. Blue stays subtle: a pale tint on selection, thin lines and small icons. Never a solid fill.
4. Rings, not borders. A soft ring shadow draws cards and controls; menus and dialogs lift further.
5. Words, not ornaments. Status is a word. No status dots, decorative icons or avatars. A step list can mark each step’s state with a small circle, tick or spinner.
6. No helper prose. Labels name things; the interface does not explain itself.

## Colour

Light and dark values live in `web/styles.css`. Pick a token by its role.

- paper — page background
- sidebar — sidebar background
- surface — cards, controls and dialogs
- sub — hover and wells
- deep — tracks and pressed states
- ink — headings, labels and the primary button
- ink-soft — body text
- ink-faint — metadata and captions
- line, line-soft — rules and dividers
- accent — active icon, tab underline, focus and links
- accent-tint — selected rows
- danger — removal
- success — added lines in a diff
- code, code-ink — command blocks

## Type

Inter for the interface. Geist Mono for names, commands, versions and code.
Sizes 11, 12, 13, 15 and 18 px. Default to 13 px.
Weights 400, 500 and 600.

## Shape and density

Radius: 4 px tags, 7 px rows, 8 px controls, 10 px tracks and code, 12 px cards, 22 px dialogs.
Space in steps of 4, 8, 12, 16, 24 and 32 px.
Controls and sidebar rows are 32 px tall. Table rows are 40 px.

## Components

The primitives live in `web/components/ui`. Screens compose them; lint rejects raw buttons, inputs and hex colours anywhere else.

Button, IconButton, Input, Checkbox, GitHubMark, Textarea, Segmented, Tooltip, ChoiceCard, Tabs, Tag, Menu, Dialog, Card, Table, ListRow, Breadcrumb, CommandBlock, DiffBlock, Sidebar.

Run `pnpm dev` and open `/components` to see each one in light and dark.

## Copy

Short and in sentence case. Name the action directly.
