# 3D Graph

An Obsidian plugin that shows the graph view in three dimensions, and gives each type of file its own color in the 2D and the 3D graph. Each of the two has its own toggle in Settings > 3D Graph; turning it off, or disabling the plugin, undoes it at once.

It needs the core Graph view plugin. It works with or without [Interface Tweaks](../obsidian-interface-tweaks), [Markdown Minimap](../obsidian-md-minimap) and [Vault Tweaks](../obsidian-vault-tweaks).

## The 3D graph

It opens from the ribbon, from the button in the 2D graph's panel, or with the commands Open 3D graph and Open local 3D graph.

The 3D graph is run by Obsidian's own graph engine, so it has the same panel and shares its settings with the 2D graph: filters, groups, display, forces, time-lapse, hover previews and the right-click menu. Only the zoom, and which parts of the panel are open, are each tab's own. With several global graphs open, 2D or 3D, a change in one shows in the others at once. The layout uses the forces of the 2D graph with a third axis.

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

It stays smooth because the layout runs in a background worker, all links are one draw call on the graphics card, and nothing is drawn while nothing moves. Measured on 1,688 dots and 10,682 links (Obsidian 1.15.1, Radeon 890M, 2279 x 1666 pixels): 120 frames a second, the screen's limit, also while the layout moves.

## File types

A File types section in the panel of both graphs, and the same choices in the File types tab of the plugin's settings.

| Part | What it does |
|---|---|
| Types of files | One row per type: show or hide it, pick its color, see how many there are. It starts with the common ones: notes, canvas, images, PDF, audio and video, other files, tags, missing notes |
| Add file type | Makes a type from a name, any file endings and a color. An added type is edited or removed with the pencil in its row; so are the common ones, except notes, other files, tags and missing notes |
| Color groups | Off: the colors of the graph's Groups are ignored, so every dot shows its file type |
| File size | The size of the files' dots, compared with notes |
| Hide files left without links | Hides what was linked only to hidden types |
| Highlight with file list | The pointer on a folder or file in the file explorer lights its dots and fades the rest; the pointer on a dot marks its folders in the file explorer |
| GPU link rendering | Draws all links of the 2D graph in one call on the graphics card. Measured on 1,672 dots and 10,716 links (Obsidian 1.15.1): 13 to 14 ms a frame instead of 38. Not used while Obsidian's Arrows switch is on |

Reset, in the panel or in the settings, brings every choice back to its default, the list of types too.

The command palette has 3D Graph: Toggle color groups, listed while a graph is open.

## How it works

It is explained in `main.js`, above `graph3dWorker`, `GRAPH_NOTE_KIND`, `GraphLineBatch` and each class. The plugin relies on Obsidian internals that are not public API. If an update renames them, the File types section does not appear and a 3D tab shows a message; the 2D graph works as without the plugin. Code shared with our other plugins sits between `// ---- shared: <name>` marker comments and is kept identical in every plugin that uses it.

## Install

1. Copy `main.js` and `manifest.json` into `<vault>/.obsidian/plugins/obsidian-3d-graph/`.
2. In Obsidian, open Settings > Community plugins and enable 3D Graph.

The plugin has no build step: `main.js` is the source. Settings are saved by Obsidian in `data.json` next to it, which this repository does not track.

## Upgrading from Graph Tweaks 1.0.0

The plugin has a new id, so it starts from its defaults. To keep the choices, move `data.json` from the folder `obsidian-graph-tweaks` to `obsidian-3d-graph`, then delete the old folder.

## Where it is developed

The plugin is developed inside the vault, in `.obsidian/plugins/obsidian-3d-graph/`. This repository is a copy synced from there; changes made here directly are overwritten by the next sync.
