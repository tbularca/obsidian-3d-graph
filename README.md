# Graph Tweaks

An Obsidian plugin with tweaks for the graph view, each behind its own toggle in Settings > Graph Tweaks. Turning a toggle off undoes its tweak at once; disabling the plugin undoes them all.

It works in the global and the local graph, with or without [Interface Tweaks](../obsidian-interface-tweaks), [Markdown Minimap](../obsidian-md-minimap) and [Vault Tweaks](../obsidian-vault-tweaks). It needs the core Graph view plugin.

## What it does

The File types tweak adds a File types section to the graph's own settings panel, after Filters, and a button beside the gear that opens it. The choices are shared by every graph.

| Part | What it does |
|---|---|
| Kinds of files | One row per kind (notes, drawings, CAD drawings, PDF, SVG, other images, office files, e-books, audio and video, code, other files, tags, missing notes): show or hide it, pick its color, see how many there are. SVG images start hidden |
| Color groups | Off: the colors of the graph's Groups are ignored, so every dot shows its file type |
| File size | The size of the files' dots, compared with notes |
| Hide files left without links | Hides what was linked only to hidden kinds |
| Highlight with file list | The pointer on a folder or file in the file explorer lights its dots and fades the rest; the pointer on a dot marks its folders in the file explorer |
| Faster lines | All links drawn in one call on the graphics card. Measured on 1,672 nodes and 10,716 links (Obsidian 1.15.1): 13 to 14 ms a frame instead of 38. Not used while Obsidian's Arrows switch is on |

The command palette has Graph Tweaks: Toggle color groups, listed while a graph is open, so it can get a hotkey.

How the tweak works, and which Obsidian internals it relies on, is explained above `GRAPH_KINDS`, `GraphLineBatch` and each class in `main.js`. Those internals are not public API: if an Obsidian update renames them, the section does not appear and the graph works as without the plugin. Code shared with our other plugins sits between `// ---- shared: <name>` marker comments and is kept identical in every plugin that uses it.

## Install

1. Copy `main.js` and `manifest.json` into `<vault>/.obsidian/plugins/obsidian-graph-tweaks/`.
2. In Obsidian, open Settings > Community plugins and enable Graph Tweaks.

The plugin has no build step: `main.js` is the source. Settings are saved by Obsidian in `data.json` next to it, which this repository does not track.

## Upgrading from Interface Tweaks 3.5.0

This tweak was the Graph group of Interface Tweaks 3.5.0. Graph Tweaks reads only its own `data.json`, so choices made there do not carry over by themselves: copy the keys `graphFileTypes` and `graphFileTypeChoices` from Interface Tweaks' `data.json` into the one of Graph Tweaks while both plugins are off, or set them again. A hotkey on the color groups command has to be set again too.

## Where it is developed

The plugin is developed inside the vault, in `.obsidian/plugins/obsidian-graph-tweaks/`. This repository is a copy synced from there; changes made here directly are overwritten by the next sync.
