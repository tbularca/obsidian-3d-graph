<h1 align="center">3D Graph</h1>

<p align="center">Obsidian's graph view in three dimensions, and a color for each type of file.</p>

<p align="center">
  <a href="#features">Features</a> &nbsp;·&nbsp;
  <a href="#controls">Controls</a> &nbsp;·&nbsp;
  <a href="#file-types">File types</a> &nbsp;·&nbsp;
  <a href="#backup">Backup</a> &nbsp;·&nbsp;
  <a href="#install">Install</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/3d-graph-dark.gif">
    <img src="images/3d-graph-light.gif" alt="The graph of a vault turns in three dimensions; pointing at a folder lights its dots; then the view zooms in">
  </picture>
</p>

3D Graph is an Obsidian plugin that does three things: it shows the graph view in 3D, gives each type of file its own color in the 2D and the 3D graph, and gives the 2D graph a smoother start. Each has its own toggle in Settings > 3D Graph, under a small example graph that shows what they change. Turning one off, or disabling the plugin, undoes it at once.

It needs the core Graph view plugin.

## Features

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/features-dark.svg">
    <img src="images/features-light.svg" alt="Three cards: the 2D graph, the 3D graph and the window for a file type of your own">
  </picture>
</p>

### The 3D graph

It opens from its ribbon button, or with the commands Open 3D graph and Open local 3D graph.

The 3D graph is run by Obsidian's own graph engine, so it has the same panel and shares its settings with the 2D graph: filters, groups, display, forces, time-lapse, hover previews and the right-click menu. Only the zoom, and which parts of the panel are open, are each tab's own. With several global graphs open, 2D or 3D, a change in one shows in the others at once. The layout uses the forces of the 2D graph with a third axis.

### Controls

| Action | Effect |
|---|---|
| Drag an empty spot | Turn |
| Right-drag, or Shift or Ctrl + drag | Move |
| Wheel, or `+` and `-` | Zoom, with the wheel towards the pointer |
| Arrow keys | Turn; Shift makes it faster |
| Click a dot | Open the file; middle click or Ctrl + click in a new tab |
| Shift + click a dot | Fly to it |
| Drag a dot | Pull it |
| Double-click an empty spot | Show the whole graph |
| One finger, two fingers | Turn; move and zoom |

The panel has two more buttons: show the whole graph, and fly to the open note. As in the 2D graph, names appear when you zoom in, or on the dot under the pointer.

### Settings of the 3D graph

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="images/settings-dark.gif">
    <img src="images/settings-light.gif" alt="Changing the link opacity, the strength of what is not lit and the turn speed; the small graph follows">
  </picture>
</p>

These settings are for the 3D graph only, on the Graph page of the plugin's settings. Open graphs follow them at once, and so does the example at the top of the page, which stays in view in a smaller version while you scroll, its pictures side by side where the page is wide enough (in a low window it scrolls away). On a phone or tablet it takes that smaller size in one step. It plays a short move at the new speed when you change one of the two speeds, and has the ribbon button beside it.

<details>
<summary><b>All settings of the 3D graph</b></summary>

| Setting | Default | What it does |
|---|---|---|
| Names at once | 70 | The most names shown at the same time, up to 200 |
| Length of names | 36 letters | A longer name is cut, except on the dot under the pointer |
| Link opacity | 50% | How strongly links are drawn; not Link force, the pull set in the graph's panel |
| Strength of what is not lit | 12% | What stays of the other dots, links and names while some are lit |
| Fade with distance | 70% | How much of their color the farthest dots and links lose |
| Turn speed | 100% | For dragging and the arrow keys |
| Zoom speed | 100% | For the wheel, `+` and `-` |
| Ribbon button | on | The button that opens the 3D graph; the commands work without it. It keeps the place you drag it to |

</details>

### Speed

A graph fades in once its layout has taken shape, then settles gently with the camera on all of it, until you turn, move or zoom it. On 1,687 dots and 10,243 links (Obsidian 1.16.2, Radeon 890M) that takes about 0.7 seconds after the click.

It stays smooth because the layout runs in a background worker, all links are one draw call on the graphics card, and nothing is drawn while nothing moves. Measured on 1,688 dots and 10,682 links (Obsidian 1.15.1, Radeon 890M, 2279 x 1666 pixels): 120 frames a second, the screen's limit, also while the layout moves.

### Smooth start of the 2D graph

Obsidian shows its own graph before the dots have moved apart: they stand in a clump, then spread while the view zooms out. With this setting on, the graph stays empty for up to a second and fades in with its dots already spread, at the zoom it was left at. A new local graph that would not fit starts zoomed out. A click, the wheel or a key shows the graph at once. The layout and the graph's own settings stay as they are.

### File types

The panel of both graphs has a File types section, and the File types page of the plugin's settings has the same choices. An example at the top of that page shows a dot of every type in its color and size, with the hidden types faded.

| Part | What it does |
|---|---|
| Types of files | One row per type: show or hide it, set its color, see how many there are. It starts with the common ones: notes, canvas, images, PDF, audio and video, other files, tags, missing notes |
| Color of a type | Any CSS color, one for both modes or one each for light and dark mode, and a strength |
| Add file type | Makes a type from a name, any file endings and a color |
| Color groups | Off: the colors of the graph's Groups are ignored, so every dot shows its file type |
| File size | The size of the files' dots, compared with notes |
| Hide files left without links | Hides what was linked only to hidden types |
| Highlight with file list | The pointer on a folder or file in the file explorer lights its dots and fades the rest; the pointer on a dot marks its folders in the file explorer |
| Name of a hovered dot | In the 2D graph, the name of the dot under the pointer has an outline in the background's color, as in the 3D graph, so lines behind it do not hide it |
| GPU link rendering | Draws all links of the 2D graph in one call on the graphics card. Not used while Obsidian's Arrows switch is on |

<details>
<summary><b>More about colors, types and GPU link rendering</b></summary>

**Colors.** The window previews a color in light and dark mode, and the open graphs show it while you pick; Cancel takes it back. While a typed color is not valid, Save is dimmed; pressing it takes you to the field, which says what is wrong. Less strength makes the dots see-through in the 2D graph and fades them into the background in the 3D graph. Notes, tags and missing notes start in the theme's own color.

**Your own types.** The window of Add file type previews the new dots in light and dark mode, and nothing changes until you save. The pencil in a type's row opens it again, and the bin removes it. The common types have both too, except notes, other files, tags and missing notes.

**GPU link rendering.** Measured on 1,672 dots and 10,716 links (Obsidian 1.15.1), a frame takes 13 to 14 ms instead of 38.

</details>

Reset, in the panel or in the settings, brings every choice back to its default, the list of types too.

## Commands

The commands are Open 3D graph, Open local 3D graph and Toggle color groups, which is listed while a graph is open.

The page Commands and shortcuts lists them, each with its shortcut, a button that opens Obsidian's Hotkeys settings at that command, and a switch. A command switched off leaves the command palette and its shortcut does nothing; switched on again, it has its shortcut back. While a command is off, the button to its hotkey is locked and dimmed.

## Reset and backup

A reset arrow stands on a setting only while it differs from its default. The one beside a tweak's switch puts back everything in its box, and asks first when a list or several settings would go.

### Backup

On the first page of the settings:

- **Export settings** saves all settings in a file, in a place you choose. Its lists can hold names of folders and files from your vault, so look at it before you share it.
- **Import settings** reads such a file. A window lists what will change, with the old and the new value, before anything does.
- **Restore an earlier version** offers the last 10 versions. One is saved before the first change of a day, and before every reset, import and restore. They are in `settings-backups.json`, beside `data.json`; Obsidian Sync does not copy that file.
- **Reset all settings** lists what goes back to its default and saves a version first, so you can return to it.

The buttons at the bottom of the page open an issue, the source code, the license and the releases on GitHub.

## Install

Needs Obsidian 1.13.1 or later.

1. Copy `main.js` and `manifest.json` into `<vault>/.obsidian/plugins/obsidian-3d-graph/`.
2. In Obsidian, open Settings > Community plugins and enable 3D Graph.

## Development

How the graphs work is explained in `main.js`, above `graph3dWorker`, `GRAPH_NOTE_KIND`, `GraphLineBatch` and each class. The plugin relies on Obsidian internals that are not public API. If an update renames them, the File types section does not appear and a 3D tab shows a message; the 2D graph works as without the plugin.

The plugin has no build step: `main.js` is the source. Settings are saved by Obsidian in `data.json` next to it, which this repository does not track.

The plugin is developed inside the vault, in `.obsidian/plugins/obsidian-3d-graph/`. This repository is a copy synced from there; changes made here directly are overwritten by the next sync.

## Credits

The people and projects this plugin builds on are listed in [CREDITS.md](CREDITS.md).

## License

[MIT](LICENSE)
