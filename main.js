/* 3D Graph (2026-12-26): Obsidian's graph in three dimensions, and
   file types in both graphs, each with a toggle in Settings > 3D Graph.

   How a toggle works: a tweak's CSS is a <style> element, present in the
   page only while its toggle is on, and its code (GraphFileTypes,
   Graph3dViews, Graph2dStarts) follows the toggle too. Turning it off or disabling the
   plugin gives every open graph back to Obsidian at once.

   Why the CSS lives here and not in .css files: Obsidian Sync copies only
   manifest.json, main.js, styles.css and data.json of a plugin (isPluginFile,
   Obsidian 1.15.0 app.js), so a css/ folder would not reach other devices.

   ## The tweaks

   3D graph (2026-12-26): a graph tab in three dimensions, global or local,
   run by Obsidian's own graph engine; details above graph3dWorker. Its look
   and speed settings reach the code as one object of numbers (graph3dTuning).

   Smooth start of the 2D graph (2026-12-30): Obsidian's own graph fades in
   once its dots have spread out; details above class Graph2dStart.

   File types in the graph (2026-12-26): a "File types" section in the graph
   view's own settings panel, with a button that opens it: show or hide,
   color and count per kind of file, and a list of kinds the user can edit;
   details above GRAPH_NOTE_KIND and class GraphFileTypes. The same choices
   are on the File types page of the settings (GraphSettingTab), under a
   sample dot of every kind (drawFileTypesSample). The Graph page has a small
   made-up graph on top, in 2D and in 3D, and the ribbon button (GraphSample).

   ## Files and checking a change

   Settings are read and written with loadData() / saveData(): the file
   data.json beside this one. The settings keys are the `key` fields of the
   GROUPS table, GRAPH_CHOICES_KEY for the choices made in the graph and
   disabledCommands (PluginCommands). Earlier versions of the settings are
   in settings-backups.json (SettingsBackups).

   There is no node on this machine. `gjs main.js` parses the whole file
   before running it: a SyntaxError means broken code, while
   "ReferenceError: require is not defined" means the syntax is fine.
   The pure functions have gjs tests in the repository,
   obsidian-3d-graph/tests/ (not tracked there):
   tests/run_tests.sh [main.js] runs them, on this copy before an export.
   Every commit of the repository (the vault's .export/plugin_export.py
   makes them) raises the version in manifest.json, in "version" and at
   the end of "description", and starts its message with it (2026-12-02): the minor number when the commit adds or changes a feature
   (1.0.0 -> 1.1.0), only the patch number when it holds fixes alone
   (1.1.0 -> 1.1.1). */
const { Plugin, PluginSettingTab, Setting, Notice, debounce, setIcon, Modal, setTooltip, ItemView, Keymap, SettingGroup, AbstractInputSuggest, Platform } = require("obsidian");

// ---- shared: core-plugin ----
/* A core plugin, on. id = its key in .obsidian/core-plugins.json.
   app.internalPlugins.getEnabledPluginById returns the plugin only while it
   is on (internal, Obsidian 1.15.1 app.js). */
const corePlugin = (id, name) => ({
  id,
  text: `the core ${name} plugin`,
  isMet: (app) => !!app.internalPlugins.getEnabledPluginById(id),
});
// ---- end shared: core-plugin ----

// ---- shared: css-string ----
// A text as the inside of a double-quoted CSS string: a backslash, a quote or a line break would end it early
const cssStringContent = (text) =>
  text.replace(/[\\"]/g, "\\$&").replace(/[\n\r\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `);
// ---- end shared: css-string ----

// ---- shared: window-frames ----
/* Popout windows (2026-12-01: a note in a popout kept a blank
   minimap). A tab dragged out or opened in a new window lives in another
   window, with its own rendering: frames, ResizeObserver and computed style
   must come from that window, or they never see its elements change size.
   Obsidian gives every node its window as el.win (1.15.1 app.js: Node.win =
   this.doc.defaultView || window), and fires the workspace events
   "window-open" and "window-close" (app.js) around a popout. */
const windowOf = (el) => el.win ?? window;

/* One requestAnimationFrame per window for a set of changed items (tabs):
   each item is handled by its own window's next frame, once, however many
   times it was asked for. run(item, flag) does the work; flag is true if
   any of the requests for that item asked for it (e.g. a full repaint). */
class WindowFrames {
  constructor(run) {
    this.run = run;
    this.pending = new Map(); // window -> Map(item -> flag): what its next frame handles
    this.requests = new Map(); // window -> its pending requestAnimationFrame id
  }

  request(win, item, flag = false) {
    let items = this.pending.get(win);
    if (!items) {
      items = new Map();
      this.pending.set(win, items);
    }
    items.set(item, flag || items.get(item) === true);
    if (this.requests.has(win)) return;
    const id = win.requestAnimationFrame(() => {
      this.requests.delete(win);
      const due = this.pending.get(win) ?? new Map();
      this.pending.delete(win);
      for (const [dueItem, dueFlag] of due) this.run(dueItem, dueFlag);
    });
    this.requests.set(win, id);
  }

  /* Drop an item (its tab closed); a window left with nothing to do loses
     its request, so a closed popout is not kept alive by it */
  forget(item) {
    for (const [win, items] of [...this.pending]) {
      items.delete(item);
      if (items.size > 0) continue;
      this.pending.delete(win);
      if (this.requests.has(win)) win.cancelAnimationFrame(this.requests.get(win));
      this.requests.delete(win);
    }
  }

  cancelAll() {
    for (const [win, id] of this.requests) win.cancelAnimationFrame(id);
    this.requests.clear();
    this.pending.clear();
  }
}
// ---- end shared: window-frames ----

// ---- shared: styled-tooltips ----
/* Tooltips with a layout (2026-12-02), such as
   the settings' full explanations. A tooltip's text is plain (setText,
   1.15.1 app.js), so its lines cannot be styled by CSS alone. A tooltip
   created with STYLED_TOOLTIP_CLASS (setTooltip's classes option) is
   rebuilt as one element per line: left-aligned, a block title (a line
   ending in ":") bold in the accent colour, a check or an x at a line's
   end green or red, an empty line kept one line
   tall. Obsidian adds the tooltip to document.body, or sets new text in
   the one already shown; both are childList changes, which the observers
   see as a microtask, before the next paint. Same lines and font size, so
   the tooltip keeps the size Obsidian placed it by. Inline styles, so it
   needs no tweak's CSS to be on. Always on: only body's own children are
   watched (not its subtree, which would see every change in the app).
   Settings opens in a window of its own, with its own body, which watch()
   adds (2026-12-30).
   A tooltip already rebuilt has no text left to rebuild (styleTooltip),
   so a second observer of this class leaves it alone. */
const STYLED_TOOLTIP_CLASS = "interface-tweaks-styled-tooltip";

class StyledTooltips {
  constructor(plugin) {
    this.tooltipEl = null; // the styled tooltip being watched for new text
    this.bodyObserver = new MutationObserver((mutations) => this.onBodyChange(mutations));
    this.tooltipObserver = new MutationObserver(() => this.styleTooltip(this.tooltipEl));
    this.watch(document);
    plugin.register(() => {
      this.bodyObserver.disconnect();
      this.tooltipObserver.disconnect();
    });
  }

  /* Watch a window's document too. Asked for again, it changes nothing (MDN,
     MutationObserver.observe), and a closed window is not kept alive. */
  watch(doc) {
    this.bodyObserver.observe(doc.body, { childList: true });
  }

  // A styled tooltip was added: style it and watch it for new text while it shows
  onBodyChange(mutations) {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!node.instanceOf(HTMLElement) || !node.classList.contains(STYLED_TOOLTIP_CLASS)) continue;
        this.tooltipObserver.disconnect();
        this.tooltipEl = node;
        this.styleTooltip(node);
        this.tooltipObserver.observe(node, { childList: true });
      }
    }
  }

  // Rebuild the text as lines (see above); the arrow element Obsidian adds stays last
  styleTooltip(tooltipEl) {
    if (!tooltipEl?.classList.contains(STYLED_TOOLTIP_CLASS)) return;
    const textNodes = [...tooltipEl.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
    if (textNodes.length === 0) return; // already rebuilt: this was our own change
    const text = textNodes.map((node) => node.textContent).join("");
    for (const node of textNodes) node.remove();
    tooltipEl.style.textAlign = "left";
    const arrowEl = tooltipEl.querySelector(".tooltip-arrow");
    for (const line of text.split("\n")) {
      // A no-break space keeps an empty line one line tall
      const lineEl = createDiv({ text: line === "" ? " " : line });
      // A requirement line ends in a check or an x (TweaksSettingTab.requirementLines): green or red
      const endMark = [MET_MARK, MISSING_MARK].find((mark) => line.endsWith(` ${mark}`));
      if (endMark) {
        lineEl.setText(line.slice(0, -endMark.length));
        const markEl = lineEl.createSpan({ text: endMark });
        markEl.style.color = endMark === MET_MARK ? "var(--text-success)" : "var(--text-error)";
      }
      if (line.endsWith(":")) {
        lineEl.style.fontWeight = "var(--font-bold)";
        lineEl.style.color = "var(--text-accent)";
      }
      tooltipEl.insertBefore(lineEl, arrowEl);
    }
  }
}
// ---- end shared: styled-tooltips ----

// ---- shared: color-value ----
/* A color in the settings (2026-12-30). A color value is:
   - a string: any CSS color, or the name of one of the plugin's presets
     (id -> { name, css }); the same in light and dark mode, at full strength;
   - or { base, light, dark, strength }: base as above; light and dark, both
     optional, replace it in that mode; strength, a whole percent, mixes the
     color with transparent.
   No value, or one with an invalid part, means the default color. */
const COLOR_FULL_STRENGTH = 100; // %

/* Whether the text is one CSS color. CSS.supports closes an open "rgb(" or
   comment by itself; in a style sheet it would swallow the rules after it.
   It also accepts nearly anything beside a var(), so only the characters of
   a color pass, and no address: the text can come from an imported file. */
function isCssColor(text) {
  const isClosed = text.split("(").length === text.split(")").length && !text.includes("/*");
  const isPlain = /^[\p{L}\w\s#%.,()+*/-]+$/u.test(text) && !/url\(/i.test(text);
  return isClosed && isPlain && CSS.supports("color", text);
}

// A color value as { base, light, dark, strength }, all four filled in; null when there is none or it is invalid
function colorParts(value, presets = {}) {
  const { base, light, dark, strength } = typeof value === "string" ? { base: value } : (value ?? {});
  const [baseText, lightText, darkText] = [base, light ?? base, dark ?? base].map((color) =>
    typeof color === "string" ? color.trim() : ""
  );
  const isColor = (text) => Object.hasOwn(presets, text) || isCssColor(text);
  if (![baseText, lightText, darkText].every(isColor)) return null;
  const percent = strength ?? COLOR_FULL_STRENGTH;
  if (!Number.isInteger(percent) || percent < 0 || percent > COLOR_FULL_STRENGTH) return null;
  return { base: baseText, light: lightText, dark: darkText, strength: percent };
}

// The parts as the shortest color value: a plain string when only one color is set
function shortColorValue({ base, light, dark, strength }) {
  // A base neither mode uses says nothing: the light color takes its place
  const usedBase = base === light || base === dark ? base : light;
  const value = { base: usedBase };
  if (light !== usedBase) value.light = light;
  if (dark !== usedBase) value.dark = dark;
  if (strength !== COLOR_FULL_STRENGTH) value.strength = strength;
  return Object.keys(value).length === 1 ? usedBase : value;
}

/* A color value as one CSS color, which follows light and dark mode by
   itself: light-dark() reads the color-scheme that .theme-light and
   .theme-dark set (1.16.2 app.css). null: no value, use the default. */
function colorCss(value, presets = {}) {
  const parts = colorParts(value, presets);
  if (parts === null) return null;
  const cssOf = (text) => (Object.hasOwn(presets, text) ? presets[text].css : text);
  const light = cssOf(parts.light);
  const dark = cssOf(parts.dark);
  const color = light === dark ? light : `light-dark(${light}, ${dark})`;
  if (parts.strength === COLOR_FULL_STRENGTH) return color;
  return `color-mix(in srgb, ${color} ${parts.strength}%, transparent)`;
}

/* The numbers behind a CSS color, for a canvas or WebGL, which know neither
   variables nor modes: { hex: "#rrggbb", alpha: 0 to 1 }, as the color looks
   inside el now; null when a variable in it is missing, or el is in no
   window. It costs a style calculation: keep the result until "css-change".
   Relative color syntax makes the browser answer in one form, color(srgb ...);
   background-color, because it is not inherited, so a missing variable gives
   no color instead of the parent's. */
const RESOLVED_COLOR = /^color\(srgb (\S+) (\S+) (\S+?)(?: \/ (\S+))?\)$/;

function resolveCssColor(el, css) {
  const probeEl = el.createSpan();
  probeEl.style.display = "none";
  probeEl.style.backgroundColor = `rgb(from ${css} r g b / alpha)`;
  const match = RESOLVED_COLOR.exec(el.win.getComputedStyle(probeEl).backgroundColor);
  probeEl.remove();
  if (match === null) return null;
  // A wide-gamut color can lie outside 0 to 1
  const toByte = (level) => Math.round(Math.min(Math.max(Number(level), 0), 1) * 255);
  const bytes = match.slice(1, 4).map(toByte);
  return {
    hex: `#${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`,
    alpha: match[4] === undefined ? 1 : Number(match[4]),
  };
}
// ---- end shared: color-value ----

// ---- shared: settings-tab ----
/* The settings framework (2026-12-02; pages and boxes 2026-12-30): a
   page per group with an example on top, info buttons, the reset-all modal,
   requirement lines; since the same day also reset arrows only where there
   is something to reset, a page for the commands, export, import and
   earlier versions of the settings, and links to GitHub.
   Defined outside this block: GROUPS (its settings), ITEMS and DEFAULTS
   (built from GROUPS), GROUPS_HEADING (the title above the groups on the
   first page), RESET_ALL_TEXT (what the reset-all window says) and REPO_URL
   (the repository on GitHub, without a slash at the end); the tab reads plugin.settings,
   plugin.manifest, plugin.backups, plugin.pluginCommands and calls
   plugin.save() and plugin.replaceSettings(). */

/* GROUPS: every tweak, grouped as in the settings. The settings pages, the
   defaults and the <style> elements are all built from this table, so a new
   tweak is one new item there (plus its CSS builder or its code).

   A group: name, desc (one line under its name on the first page), items
   and, where the settings can be shown at work, preview: the example at the
   top of its page (SettingsPreview). A preview:
   - draw: a function (plugin, sampleEl) that fills sampleEl and returns
     { refresh, release, shrink }, all optional. refresh brings the sample
     in line with the settings; release frees what the sample holds outside
     its elements; shrink(share) is for `stays`. draw runs before the page is in
     the window, so sizes and
     computed colors are read in refresh, which runs right after;
   - isShown: a function (plugin), false while there is nothing to show;
     without it the example always shows;
   - stays: true keeps it in view while the settings under it are scrolled,
     in a small version that shrink lays out (keepInView), for a page
     longer than the window.

   An item:
   - key: its name in the settings (data.json);
   - name, desc: the texts of its row in the settings;
   - type: "dropdown" for a choice from `options` (value: label); without a
     type the item is an on/off toggle;
   - default: the dropdown's starting option; for a toggle, `false` starts it
     off (a toggle without `default` starts on);
   - heading: the title above the item's box, one to three words in sentence
     case. It names the subject of that box and of the ones after it, up to
     the next heading, and is not the name of the first row. An item with a
     heading starts a new box;
   - endsExample: true on an item with a heading, when its settings and the ones
     under it change nothing in the example above: it leaves there (`stays`);
   - css: a function (settings) => CSS text, in the page while the item is on;
   - sliders, dropdowns, colors, lists: settings shown under the toggle
     while it is on, each with its own key, name and default, and optional
     short and desc like an item's. A slider also has unit, min, max, step; a
     dropdown options.

   A color: a swatch that opens ColorWindow. Its value is a color value
   (colorParts). default: what is saved without a choice, usually nothing;
   defaultColor: the color value used then. part: the setting is an object of
   color values and this is the one under that name (key.part), there only
   while it is not on its default. presets, hasStrength, title: as in
   ColorWindow; drawPreview: as there, called with (boxEl, plugin).

   A list: an array, with a row to add an entry and a box with the entries,
   which can be dragged and deleted. It has
   - clean: a function (text, plugin) that gives the entry's text as saved,
     "" when there is nothing usable in it;
   - choices: a function (plugin), the texts offered while typing;
   - placeholder, addText (the reason shown for an empty field), emptyText
     (shown in an empty list);
   - for entries that are more than their text: textOf(entry); idOf(text),
     equal for texts that mean the same; add(text, plugin), which saves the
     new entry itself; describe(entry, plugin), a line under its name;
     drawEntry(row, entry, replace, plugin), controls on its row, where
     replace(changed) saves the entry changed; fullText(entry), all of the
     entry in words, where a change of the settings is listed. */

const MET_MARK = "✓"; // check mark
const MISSING_MARK = "✗"; // ballot x

// Key of the per-note flags in data.json (NoteFlags): not settings, so Reset all keeps them
const NOTE_STATE_KEY = "noteState";

// The settings shown under an item's toggle
const subSettings = (item) => [
  ...(item.dropdowns || []),
  ...(item.sliders || []),
  ...(item.colors || []),
  ...(item.lists || []),
];

/* A default as a new value: an array or object from DEFAULTS itself would be
   shared with the settings, and a change to one would change the other */
const freshDefault = (value) => structuredClone(value);

// The color value saved for a color setting (see GROUPS); null while it is on its default
function savedColor(settings, { key, part, default: savedDefault }) {
  const saved = part === undefined ? settings[key] : settings[key]?.[part];
  return saved === undefined || saved === savedDefault ? null : saved;
}

// What to save under the color setting's key once its color is value; null: back to the default
function settingWithColor(settings, { key, part, default: savedDefault }, value) {
  if (part === undefined) return value ?? freshDefault(savedDefault);
  const colors = { ...settings[key] };
  if (value === null) delete colors[part];
  else colors[part] = value;
  return Object.keys(colors).length > 0 ? colors : undefined; // undefined: the key is left out of data.json
}

// The operations on a list setting; each gives a new array, since code that follows a list compares arrays
const listWithout = (entries, index) => entries.toSpliced(index, 1);
const listReplaced = (entries, index, entry) => entries.with(index, entry);
const listMoved = (entries, from, to) => entries.toSpliced(from, 1).toSpliced(to, 0, entries[from]);

const listTextOf = (list, entry) => (list.textOf ? list.textOf(entry) : entry);

// Why a cleaned text cannot become an entry of the list, or null when it can
function listRefusal(list, entries, text) {
  if (text === "") return list.addText;
  const idOf = list.idOf ?? ((entryText) => entryText);
  const isListed = entries.some((entry) => idOf(listTextOf(list, entry)) === idOf(text));
  return isListed ? `${text} is already in the list.` : null;
}

const LIST_INPUT_WIDTH = "12em"; // a wider one wraps the row when it shows an error, limited to half the box (1.16.2 app.css)
const RESET_ICON = "lucide-rotate-ccw";
const MISSING_PLUGIN_OPACITY = "0.5"; // a row with a missing requirement
const INFO_ICON = "info"; // the button whose tooltip holds a setting's full explanation (Lucide, in Obsidian 1.15.1)
const INFO_TOOLTIP_DELAY_MS = 500; // hover time before that tooltip shows (2026-12-02)
const WIDE_TOOLTIP_CLASS = "mod-wide"; // Obsidian's wider tooltip, 400 px (1.15.1 app.css: .tooltip.mod-wide)
const WARNING_BUTTON_CLASS = "mod-warning"; // Obsidian's red button (1.15.1 app.css: button.mod-warning)
const SLIDER_SAVE_DELAY_MS = 300; // a dragged slider is saved once it rests this long (saveSliderSoon)
const CSS_UNIT = /^(?:px|r?em|%)$/; // written right after the number; any other unit is a word

// A slider's value with its unit: "28px", "6 letters"
const SLIDER_VALUE_SELECTOR = ".slider-value"; // the text Obsidian prints beside a slider (1.16.2 app.css)
const sliderText = ({ unit }, value) => `${value}${CSS_UNIT.test(unit) ? "" : " "}${unit}`;

/* A round thumb on a slider, on Android only (2026-12-31: "the marker
   on the bars is too tall, make it a ball"). There Obsidian's own is a line
   4 px wide and 44 px tall (1.16.2 app.css: .is-android); its track stays. */
const ROUND_THUMB_PX = 26;

function roundSliderThumb(sliderEl) {
  if (!Platform.isAndroidApp) return;
  sliderEl.setCssProps({
    "--slider-thumb-width": `${ROUND_THUMB_PX}px`,
    "--slider-thumb-height": `${ROUND_THUMB_PX}px`,
    "--slider-thumb-radius": "50%",
    "--slider-thumb-scale-active": "1.15",
  });
}

/* A color input on a row. Obsidian's component reports a color only once
   the picker closes ("change", 1.15.1 app.js); the element's own "input"
   event reports it while it is dragged (MDN: input type="color"). */
function addLiveColorPicker(row, color, onPick) {
  row.addColorPicker((picker) => picker.setValue(color).onChange(onPick));
  const inputEl = row.controlEl.querySelector('input[type="color"]');
  inputEl?.addEventListener("input", () => onPick(inputEl.value));
}

/* The choices of a list's text field, shown under it while it is typed in
   (AbstractInputSuggest, public API). A click on one, or Enter, adds it. */
class ListSuggest extends AbstractInputSuggest {
  // getChoices(): the texts to offer; onPick(text): one was chosen
  constructor(app, inputEl, getChoices, onPick) {
    super(app, inputEl);
    this.getChoices = getChoices;
    this.onPick = onPick;
    this.choices = null; // collected at the first letter, and anew after the field was left
    inputEl.addEventListener("blur", () => (this.choices = null));
  }

  // The choices with the typed text in them, those that start with it first
  getSuggestions(query) {
    const typed = query.trim().toLowerCase();
    const positionOf = (choice) => choice.toLowerCase().indexOf(typed);
    this.choices ??= this.getChoices();
    const matching = this.choices.filter((choice) => positionOf(choice) >= 0);
    return matching.sort((first, second) => positionOf(first) - positionOf(second) || first.localeCompare(second));
  }

  renderSuggestion(choice, el) {
    el.setText(choice);
  }

  selectSuggestion(choice) {
    this.choices = null; // the one picked may be no choice any more
    this.setValue(choice);
    this.close();
    this.onPick(choice);
  }
}

/* A setting's explanation as text: GROUPS gives it as an array of lines
   (what it does, then titled blocks, "" between blocks); "" for none */
const descText = (desc) => (Array.isArray(desc) ? desc.join("\n") : desc || "");

// The one line of explanation a row shows: its summary, else the explanation's first line
const shortText = (short, desc) => short ?? descText(desc).split("\n")[0];

// Turn an Obsidian settings box (.setting-items, 1.16.2 app.css) into the box of an example: an outline, no fill
function outlinePreviewBox(boxEl) {
  boxEl.style.backgroundColor = "transparent";
  boxEl.style.border = "1px solid var(--background-modifier-border)";
}

// Room for the settings under an example that stays in view, about two rows; with less, it scrolls away
const ROOM_UNDER_EXAMPLE_PX = 240;
const SMALL_EXAMPLE_PADDING_PX = 8; // inside the box of a small example
const SMALL_EXAMPLE_ZOOM = 0.88; // of a small example that has no sizes of its own (2026-12-30: a bit smaller)
const PAGE_END_PX = 40; // this near its end, a page counts as scrolled to the last settings
const SMALL_EXAMPLE_GAP_PX = 4; // between the title bar and that box, where the heading was
const EXAMPLE_GLIDE_MS = 90; // in this time an example covers about two thirds of the way to its new size
const EXAMPLE_FRAME_MAX_MS = 40; // a late frame counts as this long, so the glide does not jump
const EXAMPLE_GLIDE_END = 0.004; // of the whole way: this near, it is there
const MOBILE_FADE_MS = 150; // of an example that changes its size or is sent away, on a phone or tablet
const MOBILE_SWITCH_BACK_PX = 12; // the small example gives way to the full one this much later than it came
const STAYING_EXAMPLE = "data-staying-example"; // on the box of every example of the page that stays

const EXAMPLE_ROOM = "data-example-room"; // on the empty element at the end of a page (addRoom)
const EXAMPLE_END = "data-example-end"; // on the first box of settings that change nothing in the example above

// Mark the box of a row as such; the row can be drawn before it is in its box
function markExampleEnd(row) {
  const mark = () => row.settingEl.closest(".setting-group")?.setAttribute(EXAMPLE_END, "");
  mark();
  Promise.resolve().then(mark);
}

// A size on its way from full (share 0) to small (share 1)
const sizeBetween = (full, small, share) => full + (small - full) * share;

/* Keep an example's box in view, right under the page's title bar, which
   Obsidian holds at the top the same way (.setting-page-titlebar, 1.16.2
   app.css), and make it smaller while the page is scrolled (2026-12-30: big at the top, then gradually the small version, which
   stays). It loses as many px as the page has moved, and its margin takes
   them over: the rows under it keep their places on the page, and none is
   covered before the example has its small size. In a low window it keeps
   its size and scrolls away with the rest.

   One step of a mouse wheel moves the page by a large part of that way, so
   the example glides to its new size over a few frames. Until it is there
   its margin still makes up for its height. With reduced motion it has the
   new size at once.

   On a page with several examples, the next one pushes this one out under
   the title bar and takes its place, so the one in view is the one of the
   settings under it. Settings that change nothing in it send it away as they
   reach it (2026-12-30; `endsExample` in GROUPS): it glides out, and comes back
   when they have gone down again.

   A page that ends before its last example has its small size gets the
   missing room at its end, or the example would stop half way.

   On a phone or tablet nothing is laid out again on the way (2026-12-31: "jumpy, jittery and laggy"): the page scrolls there without
   waiting for this code, so a size set on every frame is always late. The
   example scrolls away at its full size until only the height of the small
   one is left in view, where it sticks; there the small one takes its place,
   once, with a short fade. The next example slides over this one, and one
   that is sent away fades out.

   shrinkSample(share) lays the sample out between its full size (0) and its
   small one (1); its height has to follow the share evenly. Called once the
   page is in the window; returns { update, release }: update after the
   sample changed, release undoes it all. */
function keepInView(rowEl, shrinkSample) {
  const groupEl = rowEl.closest(".setting-group");
  const itemEl = rowEl.closest(".setting-item");
  const pageEl = rowEl.closest(".vertical-tab-content"); // the part that scrolls
  if (!groupEl || !itemEl || !pageEl) return { update: () => {}, release: () => {} };
  const titleBarEl = pageEl.querySelector(".setting-page-titlebar");
  const headingEl = groupEl.querySelector(":scope > .setting-item-heading");
  const { win } = groupEl;
  const { isMobile, isPhone } = Platform;
  const heightOf = (el) => el.getBoundingClientRect().height;

  let share = null; // as laid out now
  let sizes = null; // set by measure
  let gone = 0; // how far it is out at settings that change nothing in it: 0 in its place, 1 out of view
  groupEl.setAttribute(STAYING_EXAMPLE, "");
  // One for all examples of the page. It stays when they are released: the page
  // may only be drawn again in its place
  const roomEl = pageEl.querySelector(`[${EXAMPLE_ROOM}]`) ?? pageEl.createDiv({ attr: { [EXAMPLE_ROOM]: "" } });

  /* What ends this example: the next one that stays, or the settings that
     change nothing in it. top: where it is now, in px from the top of the page's view */
  const nextEnd = () => {
    const boxEls = [...pageEl.querySelectorAll(`[${STAYING_EXAMPLE}], [${EXAMPLE_END}]`)].filter((el) => heightOf(el) > 0);
    const nextEl = boxEls[boxEls.indexOf(groupEl) + 1];
    if (!nextEl) return { top: Infinity, isExample: false };
    const top = nextEl.getBoundingClientRect().top - pageEl.getBoundingClientRect().top;
    return { top, isExample: nextEl.hasAttribute(STAYING_EXAMPLE) };
  };
  const isLastExample = () => [...pageEl.querySelectorAll(`[${STAYING_EXAMPLE}]`)].at(-1) === groupEl;
  const setShare = (newShare) => {
    if (newShare === share) return;
    share = newShare;
    const isFull = share === 0;
    itemEl.style.padding = isFull ? "" : `${sizeBetween(sizes.padding, SMALL_EXAMPLE_PADDING_PX, share)}px`;
    // The box's corners are rounder on mobile: with less room at the sides they would cut the sample
    if (isMobile) itemEl.style.paddingInline = isFull ? "" : `${sizes.paddingInline}px`;
    if (headingEl) {
      Object.assign(headingEl.style, {
        height: isFull ? "" : `${sizeBetween(sizes.heading, 0, share)}px`,
        minHeight: isFull ? "" : "0",
        marginBottom: isFull ? "" : `${sizeBetween(sizes.headingGap, SMALL_EXAMPLE_GAP_PX, share)}px`,
        overflow: isFull ? "" : "hidden",
        opacity: isFull ? "" : String(Math.max(0, 1 - 2 * share)), // gone before its box cuts the letters
      });
    }
    shrinkSample(share);
  };

  // The end of place on a phone or tablet: only styles that stay the same
  // while the page scrolls, except at the few points where something switches
  const placeOnMobile = ({ hasRoom, isOut }) => {
    const { top, start, way, full } = sizes;
    const shadows = ["0 var(--size-4-2) var(--size-4-2) 0 var(--settings-background)"];
    // A phone's title bar is see-through (1.16.2 app.css): the rows that have
    // passed the example would show behind the title
    if (isPhone && share === 1) shadows.push(`0 -${top}px 0 0 var(--settings-background)`);
    Object.assign(groupEl.style, {
      position: hasRoom ? "sticky" : "",
      top: hasRoom ? `${share === 0 ? top - way : top}px` : "",
      opacity: isOut ? "0" : "",
      visibility: isOut ? "hidden" : "",
      transition: `opacity ${MOBILE_FADE_MS}ms, visibility ${MOBILE_FADE_MS}ms`,
      zIndex: hasRoom ? "1" : "",
      backgroundColor: hasRoom ? "var(--settings-background)" : "",
      boxShadow: hasRoom ? shadows.join(", ") : "",
    });
    if (pageEl.scrollTop < start) return;
    // The full example passes under the title bar; the small one lies over the bar's shadow
    if (titleBarEl) titleBarEl.style.zIndex = share === 0 || isPhone ? "2" : "";
    if (!isOut) pageEl.style.scrollPaddingTop = hasRoom ? `${top + full - way}px` : "";
  };

  // ms: the time since the last step of a glide; without it, straight to the
  // size for this place on the page
  const place = (ms = Infinity) => {
    // A value on its way to a goal, after this step; exactly the goal once it is near
    const glided = (value, goal) => {
      const left = (goal - value) * Math.exp(-ms / EXAMPLE_GLIDE_MS);
      return Math.abs(left) < EXAMPLE_GLIDE_END ? goal : goal - left;
    };
    const { top, start, way, full, gap } = sizes;
    const small = full - way;
    const hasRoom = pageEl.clientHeight - top - small >= ROOM_UNDER_EXAMPLE_PX;
    const scrolled = pageEl.scrollTop - start; // since the example reached the title bar
    let goal = hasRoom && way > 0 ? Math.min(1, Math.max(0, scrolled / way)) : 0;
    // One of the two sizes; back to the full one a little later, so a finger
    // resting at that point does not switch it to and fro
    if (isMobile) goal = goal > 0 && scrolled >= way - (share === 1 ? MOBILE_SWITCH_BACK_PX : 1) ? 1 : 0;
    const newShare = glided(share, goal);
    // Too much room first: with too little for a moment, a page near its end is
    // scrolled back by the browser
    if (newShare !== share) groupEl.style.marginBottom = `${full + gap}px`;
    setShare(newShare);
    sizes.height = heightOf(groupEl);
    /* The next box's margin joins this one, so its size is added to what the
       example gave up. Set before the page's length is read below */
    groupEl.style.marginBottom = share > 0 ? `${full - sizes.height + gap}px` : "";
    const next = nextEnd();
    // On mobile the full example, too, shows only the height of the small one once it sticks
    const shownHeight = isMobile ? small : sizes.height;
    const overlap = hasRoom ? Math.max(0, top + shownHeight - next.top) : 0;
    // The last settings of a page cannot come up to the example: they count as
    // reached at the page's end
    const scrollLeft = pageEl.scrollHeight - pageEl.clientHeight - pageEl.scrollTop;
    const isAtLast = next.top < Infinity && scrollLeft <= PAGE_END_PX && pageEl.scrollTop > start && share === goal;
    const goneGoal = !next.isExample && hasRoom && (overlap > 0 || isAtLast) ? 1 : 0;
    gone = glided(gone, goneGoal);
    const pushed = next.isExample ? overlap : gone * shownHeight; // px it is moved up
    if (isMobile) {
      placeOnMobile({ hasRoom, isOut: pushed >= shownHeight });
      return true;
    }
    Object.assign(groupEl.style, {
      position: hasRoom ? "sticky" : "",
      top: hasRoom ? `${top - pushed}px` : "",
      // What is above the title bar's lower edge is cut off; its shadow, under it, is not
      clipPath: pushed > 0 ? `inset(${pushed}px 0 calc(-1 * var(--size-4-4)))` : "",
      visibility: pushed >= sizes.height ? "hidden" : "",
      zIndex: hasRoom ? "1" : "", // over the rows that pass under it
      backgroundColor: hasRoom ? "var(--settings-background)" : "",
      boxShadow: hasRoom ? "0 var(--size-4-2) var(--size-4-2) 0 var(--settings-background)" : "",
    });
    // A row reached with the keyboard stops under the example that is in view
    // now, not behind it
    const isInView = pageEl.scrollTop >= start && pushed < sizes.height;
    if (isInView) pageEl.style.scrollPaddingTop = hasRoom ? `${top + small}px` : "";
    return share === goal && gone === goneGoal;
  };

  // Only for the last example, and not on a page that ends before the example
  // reaches the title bar
  const addRoom = () => {
    if (!isLastExample()) return;
    const { start, way, top, full } = sizes;
    const scrollMax = pageEl.scrollHeight - roomEl.offsetHeight - pageEl.clientHeight;
    const missing = Math.ceil(start + way - scrollMax);
    const stays = pageEl.clientHeight - top - (full - way) >= ROOM_UNDER_EXAMPLE_PX;
    const isNeeded = stays && missing > 0 && scrollMax > start;
    // Never less than the page is scrolled into now: while a page is drawn
    // again, its last example can still be missing
    const room = Math.max(isNeeded ? missing : 0, Math.ceil(pageEl.scrollTop - scrollMax));
    roomEl.style.height = room > 0 ? `${room}px` : "";
  };

  // Lay the example out at both ends to learn its two heights
  const measure = () => {
    share = null;
    setShare(0);
    Object.assign(groupEl.style, { position: "", marginBottom: "" });
    const top = titleBarEl?.offsetHeight ?? 0;
    const full = heightOf(groupEl);
    const nextEl = groupEl.nextElementSibling;
    sizes = {
      top,
      full,
      gap: nextEl ? parseFloat(win.getComputedStyle(nextEl).marginTop) || 0 : 0,
      padding: parseFloat(win.getComputedStyle(itemEl).paddingTop) || 0,
      paddingInline: parseFloat(win.getComputedStyle(itemEl).paddingInlineStart) || 0,
      heading: headingEl?.offsetHeight ?? 0,
      headingGap: headingEl ? parseFloat(win.getComputedStyle(headingEl).marginBottom) || 0 : 0,
      // How far the page is scrolled when the example reaches the title bar
      start: groupEl.getBoundingClientRect().top - pageEl.getBoundingClientRect().top + pageEl.scrollTop - top,
      pageWidth: pageEl.clientWidth,
      pageHeight: pageEl.clientHeight,
    };
    // Room for the page to stay as tall as it was, or a page scrolled to its
    // end would move
    groupEl.style.marginBottom = `${full}px`;
    setShare(1);
    sizes.way = full - heightOf(groupEl);
    place();
    addRoom(); // after place: only now is the page as long as it stays
    sizes.pageLength = pageEl.scrollHeight;
  };

  /* Measured again only if the window, the sample or the length of the page
     is not as it was left. The length changes with the rows a toggle shows or
     hides, also with those above the example */
  const isAsMeasured = () =>
    pageEl.clientWidth === sizes.pageWidth &&
    pageEl.clientHeight === sizes.pageHeight &&
    Math.abs(pageEl.scrollHeight - sizes.pageLength) <= 1 &&
    Math.abs(heightOf(groupEl) - sizes.height) < 1;

  let frame = null; // of the glide, asked for
  let lastTime = null; // of its last frame; null while it rests
  const glide = (time) => {
    frame = null;
    if (!isAsMeasured()) {
      measure();
      lastTime = null;
      return;
    }
    const FIRST_FRAME_MS = 16;
    const isThere = place(lastTime === null ? FIRST_FRAME_MS : Math.min(EXAMPLE_FRAME_MAX_MS, time - lastTime));
    lastTime = isThere ? null : time;
    if (!isThere) askFrame();
  };
  const askFrame = () => {
    frame ??= win.requestAnimationFrame(glide);
  };
  const placeAndFade = () => {
    const oldShare = share;
    place();
    const isMotionOk = !win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (share !== oldShare && isMotionOk) itemEl.animate([{ opacity: 0.2 }, { opacity: 1 }], MOBILE_FADE_MS);
  };
  // On a scroll, a new size or a changed sample
  const update = () => {
    if (!isAsMeasured()) measure();
    else if (isMobile) placeAndFade();
    else if (win.matchMedia("(prefers-reduced-motion: reduce)").matches) place();
    else askFrame();
  };
  const observer = new win.ResizeObserver(update);
  measure();
  observer.observe(pageEl);
  observer.observe(groupEl);
  pageEl.addEventListener("scroll", update, { passive: true });
  const release = () => {
    observer.disconnect();
    if (frame !== null) win.cancelAnimationFrame(frame);
    pageEl.removeEventListener("scroll", update);
    setShare(0);
    groupEl.removeAttribute(STAYING_EXAMPLE);
    const cleared = ["position", "top", "clipPath", "visibility", "zIndex", "backgroundColor", "boxShadow", "marginBottom", "opacity", "transition"];
    for (const property of cleared) groupEl.style[property] = "";
    pageEl.style.scrollPaddingTop = "";
    if (isMobile && titleBarEl) titleBarEl.style.zIndex = "";
  };
  return { update, release };
}

/* The example at the top of a group's page (2026-12-30): a sample
   drawn with the plugin's own CSS and functions, so it shows what a change
   does while a control is dragged. The page is not drawn again for that,
   so the control keeps its focus.

   Settings opens in a window of its own by default (Obsidian 1.16.2), and
   Obsidian copies the main window's <style> elements there as they change.
   It does so in a MutationObserver callback, a microtask; a refresh is a
   microtask asked for after the change, so it runs once the copy is there. It
   also runs in a covered window, which gets no animation frames. */
class SettingsPreview {
  // minHeight: px kept free until the sample is drawn, so a page drawn again does not jump
  constructor(plugin, sample, rowEl, minHeight) {
    this.plugin = plugin;
    this.sample = sample;
    this.isQueued = false; // a refresh is on its way
    this.isReleased = false;
    this.parts = {}; // what sample.draw returned
    this.staying = null; // what keepInView returned
    this.rowEl = rowEl;
    rowEl.style.minHeight = ""; // from the last example in this row (release)
    this.el = rowEl.createDiv();
    Object.assign(this.el.style, { width: "100%", minWidth: "0", minHeight: `${minHeight}px` });
    try {
      this.parts = sample.draw(plugin, this.el) ?? {};
    } catch (error) {
      this.fail(error);
    }
    // The theme changed: a canvas has to be painted in the new colors
    this.themeRef = plugin.app.workspace.on("css-change", () => this.refreshSoon());
    this.refreshSoon();
  }

  // Between full (share 0) and small (1): the sample's own way, or all of it a
  // little smaller
  shrink(share) {
    if (this.parts.shrink) this.parts.shrink(share);
    else this.el.style.zoom = share === 0 ? "" : String(sizeBetween(1, SMALL_EXAMPLE_ZOOM, share));
  }

  // Refresh once, however many changes come in the same step
  refreshSoon() {
    if (this.isQueued || this.isReleased) return;
    this.isQueued = true;
    Promise.resolve().then(() => {
      this.isQueued = false;
      return this.refresh();
    });
  }

  async refresh() {
    if (this.isReleased) return;
    try {
      await this.parts.refresh?.();
    } catch (error) {
      this.fail(error);
    }
    if (this.isReleased) return; // the page was left while the sample was drawn
    this.el.style.minHeight = "";
    if (!this.sample.stays) return;
    if (this.staying === null) this.staying = keepInView(this.el, (share) => this.shrink(share));
    else this.staying.update();
  }

  // A sample that throws gives way to a line of text; the settings under it go on working
  fail(error) {
    if (this.isReleased) return;
    console.error(`${this.plugin.manifest.name}: could not draw the example`, error);
    this.releaseParts();
    this.el.setText("The example could not be drawn.");
  }

  // Back to its full size and its place on the page
  stopStaying() {
    this.staying?.release();
    this.staying = null;
  }

  releaseParts() {
    const { release } = this.parts;
    this.parts = {};
    try {
      release?.();
    } catch (error) {
      console.error(`${this.plugin.manifest.name}: could not release the example`, error);
    }
  }

  release() {
    if (this.isReleased) return;
    this.isReleased = true;
    this.plugin.app.workspace.offref(this.themeRef);
    this.stopStaying();
    this.releaseParts();
    // The row stays as tall: Obsidian notes the page's scroll position after
    // this, for the way back to the page
    this.rowEl.style.minHeight = `${this.rowEl.offsetHeight}px`;
    this.el.remove();
  }
}

/* The plugin's tab in Settings, drawn from GROUPS (2026-12-30: "a lot
   more professional"). The first page has a box with one row per group,
   which shows how many of its tweaks are on and opens the group's own
   page; then the page of the commands, the boxes that export, import,
   restore and reset the settings, and the links to GitHub. On a group's page the rows
   stand in boxes: a tweak with settings of its own (subSettings) has a box
   where these show under its toggle while it is on, and a box more for the
   entries of a list; the others share one. Above them, a group with a `preview` has its example
   (SettingsPreview). The titles above the boxes are Obsidian's own group
   headings (`heading`), hidden together with their box. A setting that is not on its default has a reset
   arrow (addResetArrow). Every row shows a one-line summary,
   and its info button the full explanation on hover (describeRow).

   The pages are declared, not drawn by hand (getSettingDefinitions, public
   API since Obsidian 1.13.0): Obsidian draws the boxes, the arrows, the
   page titles and the back button, and its own settings search finds the
   rows. Each row is filled by its `render`. update() draws the open page
   again in place; refreshDomState() only shows or hides rows. */
class TweaksSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.sliderSaveTimer = null; // pending save of a dragged slider (saveSliderSoon)
    this.preview = null; // the SettingsPreview of the open page
    this.previewHeights = new Map(); // sample -> px, its height when it was released last (drawPreview)
    this.listInputs = new Map(); // a list's key -> the text field of its row, as drawn now
    this.resetArrows = new Set(); // per arrow on the page, a function that shows or hides it (addResetArrow)
  }

  /* Obsidian calls hide() when the tab is left, the Settings window closes
     or the tab is removed (1.15.1 app.js: closeActiveTab and openTab call
     tab.hide()): a slider save still waiting is done now, never lost. The
     example and the arrows are released here too: Obsidian does not promise
     to run a row's cleanup when the window itself goes (obsidian.d.ts, render). */
  hide() {
    this.flushSliderSave();
    this.releasePreview();
    this.resetArrows.clear();
    super.hide();
  }

  getSettingDefinitions() {
    return [
      { type: "group", id: "groups", heading: GROUPS_HEADING, items: GROUPS.map((group) => this.groupPage(group)) },
      { type: "group", id: "commands", heading: "Commands", items: [this.commandsPage()] },
      { type: "group", id: "files", heading: "Import and export", items: [this.exportRow(), this.importRow()] },
      { type: "group", id: "reset", heading: "Restore and reset", items: [this.restoreRow(), this.resetAllRow()] },
      { type: "group", id: "footer", items: [this.footerRow()] },
    ];
  }

  groupPage(group) {
    return {
      type: "page",
      name: group.name,
      desc: group.desc,
      displayValue: () => this.groupValue(group),
      items: [...this.previewBox(group), ...this.groupBoxes(group)],
    };
  }

  // The box with the group's example, first on its page; none for a group without a `preview`
  previewBox(group) {
    const sample = group.preview;
    if (!sample) return [];
    return [
      {
        type: "group",
        id: "preview",
        heading: "Example",
        visible: () => sample.isShown?.(this.plugin) ?? true,
        items: [
          {
            name: "Example",
            id: "preview",
            searchable: false, // Obsidian's settings search leaves it out
            render: (row, box) => this.drawPreview(sample, row, box),
          },
        ],
      },
    ];
  }

  // Fill the example's row; returns its cleanup, which Obsidian runs before a redraw and when the page is left
  drawPreview(sample, row, box) {
    this.releasePreview();
    row.infoEl.style.display = "none";
    row.controlEl.style.display = "none";
    outlinePreviewBox(box.listEl);
    const height = this.previewHeights.get(sample) ?? 0;
    const preview = new SettingsPreview(this.plugin, sample, row.settingEl, height);
    this.preview = preview;
    return () => {
      if (this.preview === preview) this.releasePreview();
    };
  }

  releasePreview() {
    if (this.preview === null) return;
    this.preview.stopStaying(); // the height kept for the next one is the full one
    this.previewHeights.set(this.preview.sample, this.preview.el.offsetHeight);
    this.preview.release();
    this.preview = null;
  }

  // A setting on the open page changed: its example follows
  refreshPreview() {
    this.preview?.refreshSoon();
  }

  // What a group's row says on its right: "3 of 5 on"; nothing for a group with no toggle
  groupValue(group) {
    const toggles = group.items.filter((item) => item.type !== "dropdown");
    if (toggles.length === 0) return "";
    const countOn = toggles.filter((item) => this.plugin.settings[item.key]).length;
    if (toggles.length === 1) return countOn === 1 ? "On" : "Off";
    return `${countOn} of ${toggles.length} on`;
  }

  // The boxes of a group's page, in GROUPS order
  groupBoxes(group) {
    const boxes = [];
    let sharedBox = null; // the box that takes the next tweak without sub-settings
    for (const item of group.items) {
      if (subSettings(item).length > 0) {
        boxes.push(...this.itemBoxes(item));
        sharedBox = null;
        continue;
      }
      if (sharedBox === null || item.heading !== undefined) {
        sharedBox = { type: "group", id: item.key, heading: item.heading, items: [] };
        boxes.push(sharedBox);
      }
      sharedBox.items.push(this.itemRow(item));
    }
    return boxes;
  }

  /* The boxes of a tweak with settings of its own. The entries of a list
     need a box of the type "list" (public API since Obsidian 1.13.0), which
     gives them the drag handle, the delete button and the keys: arrows to go
     from one to the next, Alt + arrows to move it, Delete. The row that adds
     an entry stands above it: the first list's at the end of the tweak's
     box, any other list's in a box of its own. */
  itemBoxes(item) {
    const boxes = [
      { type: "group", id: item.key, heading: item.heading, items: [this.itemRow(item), ...this.subRows(item)] },
    ];
    (item.lists || []).forEach((list, index) => {
      const addRow = this.subRow(item, list, (row) => this.drawListAdd(row, list));
      if (index === 0) {
        boxes[0].items.push(addRow);
      } else {
        const isOn = () => Boolean(this.plugin.settings[item.key]);
        boxes.push({ type: "group", id: `${list.key}-add`, visible: isOn, items: [addRow] });
      }
      boxes.push(this.listBox(item, list));
    });
    return boxes;
  }

  itemRow(item) {
    return {
      id: item.key,
      name: item.name,
      desc: shortText(item.short, item.desc),
      aliases: subSettings(item).map((sub) => sub.name), // so the search finds them while the toggle is off
      render: (row) => {
        if (item.endsExample) markExampleEnd(row);
        return this.drawItem(row, item);
      },
    };
  }

  // The rows under an item's toggle; its lists are in itemBoxes
  subRows(item) {
    return [
      ...(item.dropdowns || []).map((sub) => this.subRow(item, sub, (row) => this.drawDropdown(row, sub))),
      ...(item.sliders || []).map((sub) => this.subRow(item, sub, (row) => this.drawSlider(row, sub))),
      ...(item.colors || []).map((sub) => this.subRow(item, sub, (row) => this.drawColor(row, sub))),
    ];
  }

  // One row under an item's toggle, shown while it is on, filled by draw(row)
  subRow(item, sub, draw) {
    return {
      id: sub.part === undefined ? sub.key : `${sub.key}.${sub.part}`,
      name: sub.name,
      visible: () => Boolean(this.plugin.settings[item.key]),
      render: (row) => {
        draw(row);
        const isChanged = this.isEntryChanged(subEntry(sub));
        return this.addResetArrow(row, `Reset ${sub.name} to its default`, isChanged, () => this.resetSettings([sub]));
      },
    };
  }

  // The page with one row per command, made from the commands the plugin has added (PluginCommands)
  commandsPage() {
    const { pluginCommands } = this.plugin;
    const ids = [...pluginCommands.commands.keys()];
    return {
      type: "page",
      id: "commands",
      name: "Commands and shortcuts",
      desc: "Turn commands on or off and see their shortcuts.",
      displayValue: () => {
        const countOn = ids.filter((id) => pluginCommands.idsInObsidian.has(id)).length;
        if (ids.length === 1) return countOn === 1 ? "On" : "Off";
        return `${countOn} of ${ids.length} on`;
      },
      items: [{ type: "group", id: "commands", heading: "Palette commands", items: ids.map((id) => this.commandRow(id)) }],
    };
  }

  /* A command: its shortcut, a button to the Hotkeys settings and a switch.
     The button is locked while the command is off, since Obsidian does not
     list it then. Obsidian draws a tab again each time it is opened, so a
     shortcut changed in Hotkeys is right on the way back. */
  commandRow(id) {
    const { pluginCommands } = this.plugin;
    const { command, desc } = pluginCommands.commands.get(id);
    return {
      id: `command-${id}`,
      name: command.name,
      desc,
      render: (row) => {
        const isOn = pluginCommands.idsInObsidian.has(id);
        const shortcut = pluginCommands.shortcutOf(id);
        if (shortcut !== null) {
          // The look of a shortcut in Obsidian's own Hotkeys settings (1.16.2 app.css)
          const shortcutEl = row.controlEl.createSpan({ cls: "setting-hotkey mod-empty", text: shortcut || "No shortcut" });
          shortcutEl.style.alignSelf = "center";
          if (!isOn) shortcutEl.style.opacity = MISSING_PLUGIN_OPACITY;
        }
        row.addExtraButton((button) => {
          button
            .setIcon("keyboard")
            .setTooltip(`Change the shortcut of ${command.name}`)
            .setDisabled(!isOn)
            .onClick(() => pluginCommands.openHotkeys(id));
          // setDisabled leaves it looking active; this attribute has the app's look (1.16.2 app.css)
          if (!isOn) button.extraSettingsEl.setAttribute("aria-disabled", "true");
        });
        row.addToggle((toggle) => {
          toggle.setValue(isOn).onChange((value) => this.switchCommand(id, value));
          toggle.toggleEl.setAttribute("aria-label", `${command.name}: in the command palette`);
        });
      },
    };
  }

  async switchCommand(id, isOn) {
    const others = this.plugin.settings[DISABLED_COMMANDS_KEY].filter((other) => other !== id);
    await this.setAndSave(DISABLED_COMMANDS_KEY, isOn ? others : [...others, id]);
    this.update();
  }

  exportRow() {
    return {
      id: "export",
      name: "Export settings",
      desc: "Save all settings in a file. Lists in it can hold names of folders and files from this vault.",
      render: (row) => {
        row.addButton((button) => button.setButtonText("Export").onClick(() => this.exportSettings()));
      },
    };
  }

  importRow() {
    return {
      id: "import",
      name: "Import settings",
      desc: "Read the settings from an exported file. You see what changes first.",
      render: (row) => {
        row.addButton((button) => button.setButtonText("Import").onClick(() => this.chooseImport(row.settingEl.doc)));
      },
    };
  }

  restoreRow() {
    return {
      id: "restore",
      name: "Restore an earlier version",
      desc: `The last ${BACKUPS_MAX} versions, saved before the first change of a day and before every reset, import and restore.`,
      render: (row) => {
        row.addButton((button) => button.setButtonText("Choose").onClick(() => this.chooseBackup()));
      },
    };
  }

  resetAllRow() {
    return {
      id: "reset-all",
      name: "Reset all settings",
      desc: "Put every setting of this plugin back to its default.",
      render: (row) => {
        row.addButton((button) => button.setButtonText("Reset all").setDestructive().onClick(() => this.askResetAll()));
      },
    };
  }

  // The box about the plugin itself: a row of buttons that open its GitHub pages
  footerRow() {
    const pages = [
      { text: "Open an issue", icon: "bug", url: `${REPO_URL}/issues/new` },
      { text: "Source code", icon: "github", url: REPO_URL },
      { text: "License", icon: "scale", url: `${REPO_URL}/blob/HEAD/LICENSE` },
      { text: `v${this.plugin.manifest.version}`, icon: null, url: `${REPO_URL}/releases` },
    ];
    return {
      id: "footer",
      name: "About this plugin",
      searchable: false, // nothing to set here: Obsidian's settings search leaves it out
      render: (row) => {
        row.infoEl.style.display = "none";
        row.controlEl.style.display = "none";
        const buttonsEl = row.settingEl.createDiv();
        Object.assign(buttonsEl.style, {
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          gap: "var(--size-4-2)",
          width: "100%",
        });
        for (const page of pages) this.addPageButton(buttonsEl, page);
        return () => buttonsEl.remove(); // Obsidian keeps the row when it draws the page again
      },
    };
  }

  // A button that opens a web page; icon: a Lucide icon in Obsidian 1.16.2, or null
  addPageButton(parentEl, { text, icon, url }) {
    const buttonEl = parentEl.createEl("button", { attr: { "aria-label": `${text}: opens GitHub in the browser` } });
    buttonEl.style.gap = "var(--size-4-2)";
    if (icon !== null) setIcon(buttonEl.createSpan({ attr: { style: "display: flex" } }), icon);
    buttonEl.createSpan({ text });
    buttonEl.addEventListener("click", () => window.open(url));
  }

  notify(text) {
    new Notice(`${this.plugin.manifest.name}: ${text}`);
  }

  async exportSettings() {
    this.flushSliderSave();
    const { app, manifest } = this.plugin;
    try {
      const name = `${manifest.id}-settings-${localDay(new Date())}.json`;
      const path = await saveTextFile(app, name, exportText(this.plugin));
      if (path !== null) this.notify(`settings exported to ${path}`);
    } catch (error) {
      this.notify(`the settings could not be exported (${error.message}).`);
    }
  }

  /* Ask for the file to import. The field is made in the window the button
     is in: a browser opens the file dialog only for a window that was just
     clicked (MDN, user activation). */
  chooseImport(doc) {
    const inputEl = doc.createElement("input");
    inputEl.type = "file";
    inputEl.accept = ".json";
    inputEl.addEventListener("change", () => this.importFile(inputEl.files[0]));
    inputEl.click();
  }

  async importFile(file) {
    let text;
    try {
      text = await file.text();
    } catch (error) {
      this.notify(`the file could not be read (${error.message}).`);
      return;
    }
    const { refusal, settings, unknownCount } = readExport(text, this.plugin.manifest);
    if (refusal !== undefined) {
      this.notify(`nothing was imported. ${refusal}`);
      return;
    }
    const lines = [`From ${file.name}. The current settings are backed up first; Restore an earlier version brings them back.`];
    if (unknownCount > 0) {
      const counted = unknownCount === 1 ? "1 setting in the file is" : `${unknownCount} settings in the file are`;
      lines.push(`${counted} not known to this version and left out.`);
    }
    const changes = settingChanges(this.plugin, this.plugin.settings, settings);
    if (changes.length === 0) {
      this.notify(["the file has the settings you already have, so nothing changes.", ...lines.slice(1)].join(" "));
      return;
    }
    new ConfirmWindow(this.app, {
      title: `Import ${this.plugin.manifest.name} settings?`,
      lines,
      changes,
      confirmText: "Import",
      onConfirm: () => this.replaceAll(settings, "import", "settings imported."),
    }).open();
  }

  async chooseBackup() {
    this.flushSliderSave();
    try {
      const backups = await this.plugin.backups.list();
      const restore = (settings) => this.replaceAll(settings, "restore", "earlier settings restored.");
      new RestoreWindow(this.plugin, backups, restore).open();
    } catch (error) {
      this.notify(`the earlier versions could not be read (${error.message}).`);
    }
  }

  askResetAll() {
    const defaults = freshDefault(DEFAULTS);
    const changes = settingChanges(this.plugin, this.plugin.settings, defaults);
    if (changes.length === 0) {
      this.notify("every setting is already on its default.");
      return;
    }
    new ConfirmWindow(this.app, {
      title: `Reset all ${this.plugin.manifest.name} settings?`,
      lines: [RESET_ALL_TEXT],
      changes,
      confirmText: "Reset all",
      isWarning: true,
      onConfirm: () => this.replaceAll(defaults, "reset", "all settings reset to their defaults."),
    }).open();
  }

  // Put other settings in place of all of them, after a backup (Plugin.replaceSettings), and say so
  async replaceAll(settings, reason, doneText) {
    this.flushSliderSave();
    try {
      await this.plugin.replaceSettings(settings, reason);
      this.notify(doneText);
    } catch (error) {
      this.notify(error.message);
    }
    this.update();
    this.refreshPreview();
  }

  // Save a setting, then show or hide what depends on it (sub-settings, the example) and bring the example up to date
  async setAndSave(key, value) {
    this.plugin.settings[key] = value;
    this.refreshResetArrows();
    await this.plugin.save();
    this.refreshDomState();
    this.refreshPreview();
  }

  /* The item's own row: a dropdown, or else a toggle, with its explanation
     (describeRow) and, when it has settings under it, the reset arrow of
     its whole box. Returns the arrow's cleanup. */
  drawItem(row, item) {
    this.describeRow(row, item.short, [...(item.desc || []), ...this.requirementLines(item)]);
    if (item.type === "dropdown") {
      row.addDropdown((dropdown) =>
        dropdown
          .addOptions(item.options)
          .setValue(this.plugin.settings[item.key])
          .onChange((value) => this.setAndSave(item.key, value))
      );
    } else {
      row.addToggle((toggle) =>
        toggle.setValue(this.plugin.settings[item.key]).onChange((value) => this.setAndSave(item.key, value))
      );
    }
    const removeArrow = subSettings(item).length > 0 ? this.addBoxArrow(row, item) : undefined;
    this.markRequirements(row, item);
    return removeArrow;
  }

  /* The requirements of a tweak (see `requires` above GROUPS) as tooltip
     lines, after its explanation (2026-12-02: moved from the title
     into the info button): a "Requires:" block and an "Optional:" block
     ("docx with X", for a `part`), each line ending in a check or an x,
     which StyledTooltips colours green or red. Checked each time the page
     is drawn, so reopening it is enough. */
  requirementLines(item) {
    if (!item.requires) return [];
    const mark = (requirement) => (requirement.isMet(this.app) ? MET_MARK : MISSING_MARK);
    const required = item.requires.filter((requirement) => !requirement.part);
    const optional = item.requires.filter((requirement) => requirement.part);
    const lines = [];
    if (required.length > 0) {
      lines.push("", "Requires:", ...required.map((requirement) => `${requirement.text} ${mark(requirement)}`));
    }
    if (optional.length > 0) {
      lines.push(
        "",
        "Optional:",
        ...optional.map((requirement) => `${requirement.part} with ${requirement.text} ${mark(requirement)}`)
      );
    }
    return lines;
  }

  /* A missing requirement that is not a `part` dims the row and locks its
     toggle (2026-12-01); the saved value is kept, so the tweak works
     again once the requirement is back. Obsidian's CSS gives a disabled
     setting row no look of its own, hence the opacity. Both are set either
     way, since a redraw reuses the row. */
  markRequirements(row, item) {
    const missing = (item.requires || []).some((requirement) => !requirement.part && !requirement.isMet(this.app));
    row.settingEl.style.opacity = missing ? MISSING_PLUGIN_OPACITY : "";
    row.setDisabled(missing); // Setting.setDisabled also disables the toggle or dropdown
  }

  /* A row's explanation (2026-12-02: a clean page): one line, the
     summary (short) or else the explanation's first line; and, when there
     is more to say, an info button whose tooltip, after
     INFO_TOOLTIP_DELAY_MS, holds the full explanation (setTooltip's delay
     option, 1.15.1 app.js), laid out by StyledTooltips in Obsidian's wide
     tooltip (mod-wide, 1.15.1 app.css). Added before the row's control, so
     the button sits left of it. desc: the item's explanation, an array of
     lines (see GROUPS). */
  describeRow(row, short, desc) {
    const full = descText(desc);
    const oneLine = shortText(short, desc);
    if (oneLine) row.setDesc(oneLine);
    if (!full || full === oneLine) return;
    row.addExtraButton((button) => {
      button.setIcon(INFO_ICON).setTooltip(full, {
        delay: INFO_TOOLTIP_DELAY_MS,
        classes: [STYLED_TOOLTIP_CLASS, WIDE_TOOLTIP_CLASS],
      });
      // The tooltip shows in the window Settings is in, known only once the row is there
      const { extraSettingsEl } = button;
      extraSettingsEl.addEventListener("mouseover", () => this.plugin.styledTooltips.watch(extraSettingsEl.doc));
    });
  }

  /* A slider's or dropdown's row: "Default: ..." on its line and, when the
     sub-setting has an explanation (desc, lines like an item's), the info
     button with it (2026-12-02) */
  describeSubRow(row, subSetting, defaultText) {
    const line = `Default: ${defaultText}`;
    if (subSetting.desc) {
      this.describeRow(row, line, subSetting.desc);
    } else {
      row.setDesc(line);
    }
  }

  // A color: a swatch that opens the window with its live preview
  drawColor(row, sub) {
    const { name, title, defaultColor, presets, hasStrength, drawPreview } = sub;
    this.describeRow(row, sub.short, sub.desc);
    addColorButton(row, this.app, {
      title: title ?? name,
      value: savedColor(this.plugin.settings, sub),
      defaultColor,
      presets,
      hasStrength,
      drawPreview: (boxEl) => drawPreview(boxEl, this.plugin),
      onSave: (value) => this.setAndSave(sub.key, settingWithColor(this.plugin.settings, sub, value)),
    });
  }

  // The row that adds an entry to a list: a text field with choices, and why a text is refused
  drawListAdd(row, list) {
    this.describeRow(row, list.short, list.desc);
    row.addText((text) => {
      const { inputEl } = text;
      inputEl.style.width = LIST_INPUT_WIDTH;
      text.setPlaceholder(list.placeholder).onChange(() => row.setErrorMessage(null));
      const isNew = (choice) => listRefusal(list, this.plugin.settings[list.key], choice) === null;
      new ListSuggest(
        this.app,
        inputEl,
        () => list.choices(this.plugin).filter(isNew),
        () => this.addTyped(row, list, inputEl)
      );
      inputEl.addEventListener("keydown", (event) => {
        // An Enter that chose one of the suggestions is already handled
        if (event.key === "Enter" && !event.isComposing && !event.defaultPrevented) this.addTyped(row, list, inputEl);
      });
      this.listInputs.set(list.key, inputEl);
    });
    row.addButton((button) => button.setButtonText("Add").onClick(() => this.addTyped(row, list, this.listInputs.get(list.key))));
  }

  // Add what is typed in a list's field, or say on the row why not
  addTyped(row, list, inputEl) {
    const entries = this.plugin.settings[list.key];
    const text = list.clean(inputEl.value, this.plugin);
    const refusal = listRefusal(list, entries, text);
    row.setErrorMessage(refusal);
    if (refusal !== null) return;
    if (list.add) {
      list.add(text, this.plugin);
      return;
    }
    this.saveList(list, [...entries, text]);
    this.listInputs.get(list.key)?.focus(); // the rows are new; the next entry can be typed at once
  }

  // The entries of a list, in a box where Obsidian lets them be dragged and deleted (itemBoxes)
  listBox(item, list) {
    const entries = this.plugin.settings[list.key];
    const timesSeen = new Map(); // text -> how often so far: old settings can hold the same entry twice
    const entryRow = (entry, index) => {
      const text = listTextOf(list, entry);
      const nth = timesSeen.get(text) ?? 0;
      timesSeen.set(text, nth + 1);
      const replace = (changed) => this.saveList(list, listReplaced(entries, index, changed));
      return {
        id: `${list.key}:${nth}:${text}`, // not its index: a dragged row stays the same row in its new place
        name: text,
        desc: list.describe?.(entry, this.plugin),
        searchable: false, // the settings search is for settings, not for what is in them
        render: (row) => {
          list.drawEntry?.(row, entry, replace, this.plugin);
        },
      };
    };
    return {
      type: "list",
      id: list.key,
      visible: () => Boolean(this.plugin.settings[item.key]),
      emptyState: list.emptyText,
      items: entries.map(entryRow),
      onDelete: (index) => this.saveList(list, listWithout(entries, index)),
      onReorder: (from, to) => this.saveList(list, listMoved(entries, from, to)),
    };
  }

  /* Save a list and draw its rows again. Drawn first: Obsidian puts the
     focus on the moved row right after onReorder. The example comes after
     the save, which brings the plugin's CSS up to date. */
  async saveList(list, entries) {
    this.plugin.settings[list.key] = entries;
    const saved = this.plugin.save();
    this.update();
    await saved;
    this.refreshPreview();
  }

  // A choice between a few options, under its toggle (e.g. the PDF viewport marker's style)
  drawDropdown(row, dropdown) {
    this.describeSubRow(row, dropdown, dropdown.options[dropdown.default]);
    row.addDropdown((control) =>
      control
        .addOptions(dropdown.options)
        .setValue(this.plugin.settings[dropdown.key])
        .onChange((value) => this.setAndSave(dropdown.key, value))
    );
  }

  // Obsidian prints the value beside the slider (setDisplayFormat, public API since 1.13.0)
  drawSlider(row, slider) {
    this.describeSubRow(row, slider, sliderText(slider, slider.default));
    row.addSlider((control) => {
      roundSliderThumb(control.sliderEl);
      control
        .setLimits(slider.min, slider.max, slider.step)
        .setValue(this.plugin.settings[slider.key])
        .setDisplayFormat((value) => sliderText(slider, value))
        .setInstant(true)
        .onChange((value) => {
          this.plugin.settings[slider.key] = value;
          this.plugin.applyCss(); // the look follows the slider at once
          this.refreshPreview();
          this.refreshResetArrows();
          this.saveSliderSoon();
        });
    });
    // Beside a long name "6 letters" would break into two lines
    const valueEl = row.controlEl.querySelector(SLIDER_VALUE_SELECTOR);
    if (valueEl) valueEl.style.whiteSpace = "nowrap";
  }

  /* setInstant(true) fires onChange on every step of a drag. Writing
     data.json and rerunning the full apply() each time is wasted work, so
     they wait until the slider rests for SLIDER_SAVE_DELAY_MS. */
  saveSliderSoon() {
    window.clearTimeout(this.sliderSaveTimer);
    this.sliderSaveTimer = window.setTimeout(() => this.flushSliderSave(), SLIDER_SAVE_DELAY_MS);
  }

  // The waiting slider save, if any, done now
  flushSliderSave() {
    if (this.sliderSaveTimer === null) return;
    window.clearTimeout(this.sliderSaveTimer);
    this.sliderSaveTimer = null;
    this.plugin.save();
  }

  // Whether an entry (settingEntries) is off its default now, as a function; the default is read once
  isEntryChanged({ read }) {
    const standard = read(DEFAULTS);
    return () => !isSameValue(read(this.plugin.settings), standard);
  }

  /* A reset arrow, there only while isChanged() (2026-12-30). It is
     the first of the row's controls and hidden with `visibility`, which
     keeps its place, so nothing moves as it comes and goes; hidden like
     that, it takes no focus and no screen reader reads it. label: its
     tooltip, which names the setting. Returns the cleanup for the row's
     `render`. */
  addResetArrow(row, label, isChanged, reset) {
    let followSettings;
    row.addExtraButton((button) => {
      const { extraSettingsEl } = button.setIcon(RESET_ICON).setTooltip(label).onClick(reset);
      row.controlEl.prepend(extraSettingsEl);
      followSettings = () => {
        extraSettingsEl.style.visibility = isChanged() ? "" : "hidden";
      };
    });
    followSettings();
    this.resetArrows.add(followSettings);
    return () => this.resetArrows.delete(followSettings);
  }

  // A setting on the open page changed: the arrows follow
  refreshResetArrows() {
    for (const followSettings of this.resetArrows) followSettings();
  }

  // The arrow of a tweak with settings under it: it puts back everything in its box
  addBoxArrow(row, item) {
    const checks = itemEntries(item).map((entry) => this.isEntryChanged(entry));
    const isChanged = () => checks.some((isEntryOff) => isEntryOff());
    return this.addResetArrow(row, `Reset ${item.name} and its settings to their defaults`, isChanged, () => this.resetBox(item));
  }

  // Asked first when a list or several settings would go
  resetBox(item) {
    const { settings } = this.plugin;
    const changes = itemEntries(item)
      .map((entry) => changeOf(entry, settings, DEFAULTS))
      .filter((change) => change !== null);
    const resetAll = () => this.resetSettings([{ key: item.key, default: DEFAULTS[item.key] }, ...subSettings(item)]);
    const hasList = (item.lists ?? []).length > 0;
    if (!hasList && changes.length <= 1) {
      resetAll();
      return;
    }
    new ConfirmWindow(this.app, {
      title: `Reset ${item.name}?`,
      lines: ["These settings go back to their defaults."],
      changes,
      confirmText: "Reset",
      isWarning: true,
      onConfirm: resetAll,
    }).open();
  }

  // Put settings back to their defaults; each is { key, part, default }, as under a toggle in GROUPS
  async resetSettings(subs) {
    const { settings } = this.plugin;
    for (const sub of subs) {
      settings[sub.key] = sub.part === undefined ? freshDefault(sub.default) : settingWithColor(settings, sub, null);
    }
    await this.plugin.save();
    this.update();
    this.refreshPreview();
  }
}
// ---- end shared: settings-tab ----

// ---- shared: settings-values ----
/* The settings as values to check, compare and name (2026-12-30): for
   the reset arrows, and for the windows that say what a reset, an import or
   a restore will change.
   Defined outside this block: settingsFrom(raw), which makes valid settings
   of anything read from data.json, an export or a backup; and
   OTHER_SETTINGS, the settings that are not in GROUPS: key -> its entries
   (settingEntries), {} when there are none. */
const DISABLED_COMMANDS_KEY = "disabledCommands"; // the ids of the commands turned off (PluginCommands)
const CHANGE_LIST_MAX = 5; // entries of a list named in a change; the others are counted
const CHANGE_TEXT_MAX = 120; // characters of a value in a change

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

// Equal by content. A key that holds undefined counts as missing, as it is in data.json.
function isSameValue(first, second) {
  if (first === second) return true;
  if (Array.isArray(first) && Array.isArray(second)) {
    return first.length === second.length && first.every((entry, index) => isSameValue(entry, second[index]));
  }
  if (!isPlainObject(first) || !isPlainObject(second)) return false;
  const keys = new Set([...Object.keys(first), ...Object.keys(second)]);
  return [...keys].every((key) => isSameValue(first[key], second[key]));
}

// A copy of the settings as data.json would hold them, without the per-note flags, which name the owner's notes
function settingsCopy(settings) {
  const { [NOTE_STATE_KEY]: _, ...copied } = settings;
  return JSON.parse(JSON.stringify(copied));
}

/* A saved number as its slider could give it: out of range, the nearest
   limit; a fraction is rounded where the slider has only whole numbers */
function sliderValue({ min, max, step }, saved) {
  const inRange = Math.min(max, Math.max(min, saved));
  return Number.isInteger(min) && Number.isInteger(step) ? Math.round(inRange) : inRange;
}

/* A copy of raw saved data in which every setting of GROUPS has a value of
   the right type; one of the wrong type is left out, so its default takes
   its place. A slider's number is brought into its range (sliderValue). List
   entries and colors are checked by each plugin or where they are used. */
function withRightTypes(raw) {
  const data = isPlainObject(raw) ? structuredClone(raw) : {};
  const keepIf = (key, isRight) => {
    if (!isRight(data[key])) delete data[key];
  };
  const isOptionOf = (options) => (value) => Object.keys(options).includes(value);
  for (const item of ITEMS) {
    keepIf(item.key, item.type === "dropdown" ? isOptionOf(item.options) : (value) => typeof value === "boolean");
    for (const { key, options } of item.dropdowns ?? []) keepIf(key, isOptionOf(options));
    for (const slider of item.sliders ?? []) {
      keepIf(slider.key, Number.isFinite);
      if (slider.key in data) data[slider.key] = sliderValue(slider, data[slider.key]);
    }
    for (const { key } of item.lists ?? []) keepIf(key, Array.isArray);
    for (const { key, part } of item.colors ?? []) {
      keepIf(key, (value) => isPlainObject(value) || (part === undefined && typeof value === "string"));
    }
  }
  keepIf(DISABLED_COMMANDS_KEY, Array.isArray);
  if (DISABLED_COMMANDS_KEY in data) {
    const ids = data[DISABLED_COMMANDS_KEY].filter((id) => typeof id === "string");
    data[DISABLED_COMMANDS_KEY] = [...new Set(ids)];
  }
  return data;
}

const isKnownSetting = (key) => Object.hasOwn(DEFAULTS, key) || Object.hasOwn(OTHER_SETTINGS, key);

/* An entry stands for one setting in a comparison:
   - name: what the user knows it by;
   - read(settings): its value, made so that two values that mean the same
     are equal: a color on its default and one never chosen, for example;
   - textOf(value): the value in words; for an array, one entry of it. */

const switchText = (isOn) => (isOn ? "On" : "Off");

// A color's two modes and strength in words; null: there is none, the theme's own shows
function colorText(parts, presets = {}) {
  if (parts === null) return "the theme's own color";
  const nameOf = (color) => (Object.hasOwn(presets, color) ? presets[color].name : color);
  const { light, dark, strength } = parts;
  const colors = light === dark ? nameOf(light) : `${nameOf(light)} (light mode), ${nameOf(dark)} (dark mode)`;
  return strength === COLOR_FULL_STRENGTH ? colors : `${colors}, strength ${strength}%`;
}

function colorEntry(sub) {
  const { name, defaultColor, presets } = sub;
  return {
    name,
    read: (settings) => {
      const parts = colorParts(savedColor(settings, sub), presets) ?? colorParts(defaultColor, presets);
      return parts && { light: parts.light, dark: parts.dark, strength: parts.strength };
    },
    textOf: (parts) => colorText(parts, presets),
  };
}

// The entry of a setting under a toggle (see GROUPS)
function subEntry(sub) {
  const read = (settings) => settings[sub.key];
  if ("options" in sub) return { name: sub.name, read, textOf: (value) => sub.options[value] };
  if ("min" in sub) return { name: sub.name, read, textOf: (value) => sliderText(sub, value) };
  if ("clean" in sub) return { name: sub.name, read, textOf: sub.fullText ?? ((entry) => listTextOf(sub, entry)) };
  return colorEntry(sub);
}

// The entries of an item: its own toggle or dropdown, then the settings under it
function itemEntries(item) {
  const textOf = item.type === "dropdown" ? (value) => item.options[value] : switchText;
  const own = { name: item.name, read: (settings) => settings[item.key], textOf };
  const subs = subSettings(item).map((sub) => {
    const entry = subEntry(sub);
    return { ...entry, name: `${item.name}: ${entry.name}` };
  });
  return [own, ...subs];
}

function settingEntries(plugin) {
  const commandsEntry = {
    name: "Commands turned off",
    read: (settings) => [...(settings[DISABLED_COMMANDS_KEY] ?? [])].sort(),
    textOf: (id) => plugin.pluginCommands.nameOf(id),
  };
  return [...ITEMS.flatMap(itemEntries), ...Object.values(OTHER_SETTINGS).flat(), commandsEntry];
}

const shortened = (text) => (text.length > CHANGE_TEXT_MAX ? `${text.slice(0, CHANGE_TEXT_MAX)}...` : text);

/* A list in words, as it is on one side of a change: its entries the other
   side does not have, then how many are on both. When only the order
   differs, the entries as they stand. */
function changedListText(entries, otherEntries, textOf) {
  if (entries.length === 0) return "none";
  const isInBoth = (entry) => otherEntries.some((other) => isSameValue(other, entry));
  const own = entries.filter((entry) => !isInBoth(entry));
  const isReordered = own.length === 0 && entries.length === otherEntries.length;
  const named = isReordered ? entries : own;
  const texts = named.slice(0, CHANGE_LIST_MAX).map(textOf);
  if (named.length > CHANGE_LIST_MAX) texts.push(`${named.length - CHANGE_LIST_MAX} more`);
  if (named.length < entries.length) texts.push(`${entries.length - named.length} the same`);
  return texts.join(", ");
}

function changeOf({ name, read, textOf }, from, to) {
  const [before, after] = [read(from), read(to)];
  if (isSameValue(before, after)) return null;
  const isList = Array.isArray(before) && Array.isArray(after);
  const textOfSide = (value, other) => shortened(isList ? changedListText(value, other, textOf) : textOf(value));
  return { name, from: textOfSide(before, after), to: textOfSide(after, before) };
}

// What differs between two settings objects, in the order of the pages: [{ name, from, to }], all texts
function settingChanges(plugin, from, to) {
  const isUnknown = (key) => !isKnownSetting(key) && key !== NOTE_STATE_KEY;
  // Left by another version: they have no name, so their key stands for it
  const unknownKeys = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(isUnknown);
  const unknownEntries = unknownKeys.map((key) => ({
    name: key,
    read: (settings) => settings[key],
    textOf: (value) => JSON.stringify(value) ?? "not set",
  }));
  const entries = [...settingEntries(plugin), ...unknownEntries];
  return entries.map((entry) => changeOf(entry, from, to)).filter((change) => change !== null);
}
// ---- end shared: settings-values ----

// ---- shared: settings-backups ----
/* Earlier versions of the settings (2026-12-30), in the file
   settings-backups.json beside data.json:
     { format: 1, backups: [{ savedAt, reason, version, settings }] }
   newest first, at most BACKUPS_MAX. savedAt: ISO 8601, UTC; reason: a key
   of BACKUP_REASONS; version: the plugin's. They never hold the per-note
   flags (settingsCopy). Obsidian Sync does not copy the file (it is not one
   of the four of isPluginFile, see the header), so each device has its own. */
const BACKUPS_FILE = "settings-backups.json";
const BACKUPS_FORMAT = 1;
const BACKUPS_MAX = 10;
const BACKUP_REASONS = {
  daily: "Before the first change of that day",
  reset: "Before a reset of all settings",
  import: "Before an import",
  restore: "Before an earlier version was restored",
};
const EXPORT_FORMAT = 1;

// A date as YYYY-MM-DD, by the clock of this device
function localDay(date) {
  const parts = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  return parts.map((part) => String(part).padStart(2, "0")).join("-");
}

// The backups in the file's text; null when it is damaged or in a format this version does not know
function parseBackups(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return null;
  }
  const isBackup = (backup) =>
    isPlainObject(backup) &&
    isPlainObject(backup.settings) &&
    Object.hasOwn(BACKUP_REASONS, backup.reason) &&
    !Number.isNaN(Date.parse(backup.savedAt));
  const isKnown = isPlainObject(data) && data.format === BACKUPS_FORMAT && Array.isArray(data.backups);
  return isKnown && data.backups.every(isBackup) ? data.backups : null;
}

class SettingsBackups {
  constructor(plugin) {
    this.plugin = plugin;
    this.path = `${plugin.manifest.dir}/${BACKUPS_FILE}`;
    this.queue = Promise.resolve(); // the last job on the file; the next one waits for it
    this.lastSaved = settingsCopy(plugin.settings); // as in data.json, to know what a save changes
    this.daily = null; // { day, settings, isDone }: today's daily backup
  }

  // Run a job on the file after those already asked for, so two never read and write it at the same time
  inTurn(job) {
    const result = this.queue.then(job);
    this.queue = result.catch(() => {}); // whoever asked for the job handles its error
    return result;
  }

  list() {
    return this.inTurn(async () => (await this.read()).backups);
  }

  /* Back up settings, the current ones unless given. Resolves once they are
     in the file and verified; rejects when that failed. */
  add(reason, settings = this.plugin.settings) {
    const backup = {
      savedAt: new Date().toISOString(),
      reason,
      version: this.plugin.manifest.version,
      settings: settingsCopy(settings),
    };
    return this.inTurn(() => this.put(backup));
  }

  async put(backup) {
    const { backups, text } = await this.read();
    if (backups.length > 0 && isSameValue(backups[0].settings, backup.settings)) return;
    const dayOf = ({ savedAt }) => localDay(new Date(savedAt));
    const isSameDaily = (other) => other.reason === "daily" && dayOf(other) === dayOf(backup);
    if (backup.reason === "daily" && backups.some(isSameDaily)) return;
    await this.write([backup, ...backups].slice(0, BACKUPS_MAX), text);
  }

  // The backups, and the file's text (null: there is no file). A file that cannot be used is set aside first.
  async read() {
    let text;
    try {
      text = await this.plugin.app.vault.adapter.read(this.path);
    } catch (error) {
      // Only a missing file is an empty list: taking an unreadable one for it would overwrite its backups
      if (error.code === "ENOENT") return { backups: [], text: null };
      throw error;
    }
    const backups = parseBackups(text);
    if (backups !== null) return { backups, text };
    await this.setAside();
    return { backups: [], text: null };
  }

  async setAside() {
    const { adapter } = this.plugin.app.vault;
    const pathOf = (number) => this.path.replace(/\.json$/, `.damaged-${number}.json`);
    let number = 1;
    while (await adapter.exists(pathOf(number))) number += 1;
    await adapter.rename(this.path, pathOf(number));
    new Notice(
      `${this.plugin.manifest.name}: the file with the backups of the settings could not be read. It is kept as ${pathOf(number)}, and a new one is started.`
    );
  }

  // Write the file and read it back; when it does not hold what was written, its old text (oldText) goes back
  async write(backups, oldText) {
    const { adapter } = this.plugin.app.vault;
    const data = { format: BACKUPS_FORMAT, backups };
    try {
      await adapter.write(this.path, JSON.stringify(data, null, 2));
      const readBack = JSON.parse(await adapter.read(this.path));
      if (!isSameValue(readBack, data)) throw new Error("the file does not hold what was written");
    } catch (error) {
      await this.putBack(oldText);
      throw error;
    }
  }

  async putBack(oldText) {
    const { adapter } = this.plugin.app.vault;
    try {
      if (oldText !== null) await adapter.write(this.path, oldText);
      else if (await adapter.exists(this.path)) await adapter.remove(this.path);
    } catch (error) {
      console.error(`${this.plugin.manifest.name}: could not put the old backups back`, error);
    }
  }

  /* Called before every save. The first one of a day that changes a setting
     backs up the settings as they were before it. "The first" is remembered
     only while the plugin runs. When the backup fails, the next change of
     that day tries again, still with those settings. */
  followSave(settings) {
    const before = this.lastSaved;
    this.lastSaved = settingsCopy(settings);
    if (isSameValue(before, this.lastSaved)) return;
    const day = localDay(new Date());
    if (this.daily?.day !== day) this.daily = { day, settings: before, isDone: false };
    const { daily } = this;
    if (daily.isDone) return;
    daily.isDone = true;
    this.add("daily", daily.settings).catch((error) => {
      daily.isDone = false;
      console.error(`${this.plugin.manifest.name}: could not save the daily backup of the settings`, error);
    });
  }
}

// The text of an export file
function exportText({ manifest, settings }) {
  const data = {
    format: EXPORT_FORMAT,
    plugin: manifest.id,
    version: manifest.version,
    exportedAt: new Date().toISOString(),
    settings: settingsCopy(settings),
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

/* Read an export file for the plugin with this manifest: { settings,
   unknownCount }, valid settings and how many in the file this version does
   not know (left out); or { refusal }, why the file cannot be used. */
function readExport(text, { id, name }) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { refusal: "This file is not JSON, so it holds no settings." };
  }
  if (!isPlainObject(data) || typeof data.plugin !== "string" || !Number.isInteger(data.format)) {
    return { refusal: "This file is not an export of a plugin's settings." };
  }
  if (data.plugin !== id) return { refusal: `This file has the settings of ${data.plugin}, not of ${name}.` };
  if (data.format > EXPORT_FORMAT) return { refusal: `This file was made by a newer version of ${name}. Update the plugin first.` };
  const raw = isPlainObject(data.settings) ? data.settings : {};
  const settings = settingsCopy(settingsFrom(raw));
  // After settingsFrom, which gives a setting saved under an older name its new one
  const unknownKeys = Object.keys(settings).filter((key) => !isKnownSetting(key));
  const usedKeys = Object.keys(raw).filter((key) => key !== NOTE_STATE_KEY && !unknownKeys.includes(key));
  if (usedKeys.length === 0) return { refusal: "This file has no settings in it." };
  for (const key of unknownKeys) delete settings[key];
  return { settings, unknownCount: unknownKeys.length };
}

/* Save a text where the user chooses, in the system's dialog (the one
   Obsidian opens for its PDF export: electron.remote, internal, 1.16.2
   app.js). A phone has none: there the file goes into the vault's top
   folder, under a free name. Returns the path, or null after a Cancel. */
async function saveTextFile(app, name, text) {
  const dialog = window.electron?.remote?.dialog;
  if (dialog?.showSaveDialog) {
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: name,
      filters: [{ name: "JSON files", extensions: ["json"] }],
      properties: ["showOverwriteConfirmation"],
    });
    if (canceled || !filePath) return null;
    await require("fs").promises.writeFile(filePath, text, "utf8");
    return filePath;
  }
  const { adapter } = app.vault;
  let path = name;
  for (let number = 1; await adapter.exists(path); number += 1) path = name.replace(/\.json$/, ` ${number}.json`);
  await adapter.write(path, text);
  return path;
}
// ---- end shared: settings-backups ----

// ---- shared: plugin-commands ----
/* The plugin's commands, each of which can be turned off (2026-12-30). A command turned off is taken out of Obsidian, so it is not
   in the palette and its shortcut does nothing. Turned on, it is added under
   the same id, which is how Obsidian's hotkeys file knows it, so a shortcut
   set there works again; the plugin never touches that file. The commands
   turned off are the setting disabledCommands. An id in it that no command
   has stays there and does nothing. */
class PluginCommands {
  constructor(plugin) {
    this.plugin = plugin;
    this.commands = new Map(); // id -> { command, desc }, in the order they were added
    this.idsInObsidian = new Set(); // the ones turned on
  }

  // Use it instead of Plugin.addCommand. command: as for that one; desc: one line about it, for the settings
  add(desc, command) {
    this.commands.set(command.id, { command, desc });
    this.follow();
  }

  // Add and remove commands, so that Obsidian has those that are on
  follow() {
    const disabledIds = this.plugin.settings[DISABLED_COMMANDS_KEY];
    for (const [id, { command }] of this.commands) {
      const isOn = !disabledIds.includes(id);
      if (isOn === this.idsInObsidian.has(id)) continue;
      if (isOn) {
        this.plugin.addCommand({ ...command }); // a copy: Obsidian writes the full id and name into it
        this.idsInObsidian.add(id);
      } else {
        this.plugin.removeCommand(id);
        this.idsInObsidian.delete(id);
      }
    }
  }

  nameOf(id) {
    return this.commands.get(id)?.command.name ?? id;
  }

  /* The command's shortcut as Obsidian writes it (hotkeyManager is internal,
     1.16.2 app.js): "" without one, null when it cannot be read */
  shortcutOf(id) {
    try {
      return this.plugin.app.hotkeyManager.printHotkeyForCommand(`${this.plugin.manifest.id}:${id}`) ?? "";
    } catch (error) {
      return null;
    }
  }

  // Obsidian's Hotkeys settings, showing only this command (openTabById and setQuery are internal, 1.16.2 app.js)
  openHotkeys(id) {
    const fullName = `${this.plugin.manifest.name}: ${this.nameOf(id)}`;
    try {
      this.plugin.app.setting.openTabById("hotkeys").setQuery(fullName);
    } catch (error) {
      new Notice(`Open Settings > Hotkeys and search for "${fullName}".`);
    }
  }
}
// ---- end shared: plugin-commands ----

// ---- shared: settings-windows ----
/* The question asked before settings are replaced (2026-12-01 for the
   reset; 2026-12-30 with the list of changes). An Obsidian Modal, not
   window.confirm(), so it looks like the rest of the app. options:
   - title; lines: paragraphs above the list;
   - changes: from settingChanges, listed as "old value → new value";
   - confirmText, onConfirm: the button that does it; isWarning: it is red.
   Cancel, Esc and a click outside close it with no change. */
class ConfirmWindow extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
  }

  onOpen() {
    const { title, lines, changes, confirmText, isWarning, onConfirm } = this.options;
    this.titleEl.setText(title);
    this.modalEl.addClass(SCROLLABLE_CONTENT_CLASS); // a long list scrolls, the buttons stay in view
    for (const line of lines) this.contentEl.createEl("p", { text: line });
    const group = new SettingGroup(this.contentEl).setHeading(changes.length === 1 ? "1 change" : `${changes.length} changes`);
    for (const { name, from, to } of changes) {
      group.addSetting((row) => {
        row.setName(name).setDesc(`${from} → ${to}`);
        row.descEl.style.overflowWrap = "anywhere"; // a path or an unknown value can be one long word
      });
    }
    const buttonsEl = this.modalEl.createDiv({ cls: "modal-button-container" }); // Obsidian's modal button row
    buttonsEl.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    const confirmEl = buttonsEl.createEl("button", { text: confirmText, cls: isWarning ? WARNING_BUTTON_CLASS : ACCENT_BUTTON_CLASS });
    confirmEl.addEventListener("click", () => {
      this.close();
      onConfirm();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

// The saved versions, newest first. onRestore(settings): one was chosen and its changes confirmed.
class RestoreWindow extends Modal {
  constructor(plugin, backups, onRestore) {
    super(plugin.app);
    this.plugin = plugin;
    this.backups = backups;
    this.onRestore = onRestore;
  }

  onOpen() {
    this.titleEl.setText(`Restore earlier ${this.plugin.manifest.name} settings`);
    this.modalEl.addClass(SCROLLABLE_CONTENT_CLASS);
    if (this.backups.length === 0) {
      this.contentEl.createEl("p", {
        text: "There is no earlier version yet. One is saved before the first change of a day, and before every reset, import and restore.",
      });
      return;
    }
    const group = new SettingGroup(this.contentEl);
    for (const backup of this.backups) group.addSetting((row) => this.drawBackup(row, backup));
  }

  drawBackup(row, { savedAt, reason, version, settings }) {
    const restored = settingsCopy(settingsFrom(settings));
    const changes = settingChanges(this.plugin, this.plugin.settings, restored);
    const when = new Date(savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    const difference =
      changes.length === 0 ? "Same as now" : `${changes.length} ${changes.length === 1 ? "setting differs" : "settings differ"} from now`;
    row.setName(when).setDesc(`${BACKUP_REASONS[reason]}. Version ${version}. ${difference}.`);
    row.addButton((button) =>
      button
        .setButtonText("Restore")
        .setTooltip(`Restore the settings of ${when}`)
        .setDisabled(changes.length === 0)
        .onClick(() => this.ask(when, changes, restored))
    );
  }

  ask(when, changes, restored) {
    new ConfirmWindow(this.app, {
      title: `Restore the settings of ${when}?`,
      lines: ["The current settings are backed up first, so you can come back to them the same way."],
      changes,
      confirmText: "Restore",
      onConfirm: () => {
        this.close();
        this.onRestore(restored);
      },
    }).open();
  }

  onClose() {
    this.contentEl.empty();
  }
}
// ---- end shared: settings-windows ----

// ---- shared: preview-dialog ----
/* The windows that pick a color (2026-12-30), laid out so the effect
   of a choice shows before it is saved: on the left a "Live preview" in an
   outlined box, on the right the settings, in boxes under short headings,
   and the buttons at the bottom. The preview is always whole: in a low
   window it gets smaller, and only the settings scroll (fitPreviewDialog).
   In a narrow window or on a phone the columns do not fit side by
   side and wrap, the preview first.

   ColorWindow is the whole window for one color, addColorButton a button
   that opens it, ColorSettings the rows inside it, for a window that asks
   for more than a color. */
const PREVIEW_DIALOG_WIDTH = "720px"; // Obsidian's --dialog-max-width still keeps it inside the window
const PREVIEW_DIALOG_COLUMN_WIDTH = "260px"; // columns that would get narrower wrap
const PREVIEW_ZOOM_STEP = 0.05; // the preview is tried smaller by this much until it fits
const PREVIEW_ZOOM_MIN = 0.5; // smaller cannot be read: from here on the window scrolls
const ACCENT_BUTTON_CLASS = "mod-cta"; // Obsidian's accent button (1.15.1 app.css)
const LEFT_BUTTON_CLASS = "mod-secondary"; // at the other end of the button row (1.16.2 app.css)
const SCROLLABLE_CONTENT_CLASS = "mod-scrollable-content"; // a tall preview scrolls, the buttons stay in view (1.16.2 app.css)
const COLOR_START = "#d8cc96"; // where the color settings start when there is neither a value nor a default
const COLOR_TEXT_WIDTH = "8em"; // the text field of a color: "#rrggbb" and a little more
const CUSTOM_COLOR_ID = "custom..."; // the choice beside the presets; no CSS color or preset is called so
const INVALID_COLOR_TEXT = "Not a CSS color. Examples: #d8cc96, teal, rgb(200, 120, 120)";

// Lay out a modal; returns the two elements to fill: the preview and the settings (a SettingGroup per box)
function layOutPreviewDialog(modal) {
  modal.modalEl.addClass(SCROLLABLE_CONTENT_CLASS);
  modal.modalEl.style.width = PREVIEW_DIALOG_WIDTH;
  const columnsEl = modal.contentEl.createDiv();
  Object.assign(columnsEl.style, { display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: "var(--size-4-4)" });
  const addColumn = () => {
    const columnEl = columnsEl.createDiv();
    Object.assign(columnEl.style, { flex: `1 1 ${PREVIEW_DIALOG_COLUMN_WIDTH}`, minWidth: "0" });
    return columnEl;
  };
  const previewColumnEl = addColumn();
  const previewBoxEl = new SettingGroup(previewColumnEl).setHeading("Live preview").listEl;
  outlinePreviewBox(previewBoxEl);
  const previewEl = previewBoxEl.createDiv();
  previewEl.style.padding = "var(--size-4-4)";
  const settingsEl = addColumn();
  // In a microtask: by then the window is on the page and filled
  Promise.resolve().then(() => fitPreviewDialog(modal, { columnsEl, previewColumnEl, previewEl, settingsEl }));
  return { previewEl, settingsEl };
}

/* Keep the whole preview in view (2026-12-30): with the columns side
   by side and more in them than the window has room for, the preview is
   drawn smaller and the settings scroll in their own column. Follows the
   size of the window, of the preview and of the settings until the window
   closes. */
function fitPreviewDialog({ containerEl, contentEl }, { columnsEl, previewColumnEl, previewEl, settingsEl }) {
  if (!contentEl.isConnected) return; // closed at once
  const fit = () => {
    const { scrollTop } = settingsEl; // lost while the column is not limited
    previewEl.style.zoom = "";
    Object.assign(settingsEl.style, { maxHeight: "", overflowY: "", paddingInlineEnd: "" });
    const isSideBySide = settingsEl.getBoundingClientRect().top < previewColumnEl.getBoundingClientRect().bottom;
    const { paddingTop, paddingBottom } = contentEl.win.getComputedStyle(contentEl);
    const room = Math.floor(contentEl.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom));
    if (!isSideBySide || columnsEl.offsetHeight <= room) return;
    if (settingsEl.offsetHeight > room) {
      Object.assign(settingsEl.style, { maxHeight: `${room}px`, overflowY: "auto", paddingInlineEnd: "var(--size-4-2)" });
      settingsEl.scrollTop = scrollTop;
    }
    let zoom = 1;
    while (previewColumnEl.offsetHeight > room && zoom > PREVIEW_ZOOM_MIN) {
      zoom -= PREVIEW_ZOOM_STEP;
      previewEl.style.zoom = String(zoom);
    }
  };
  const observer = new contentEl.win.ResizeObserver(() => {
    if (contentEl.isConnected) fit();
    else observer.disconnect();
  });
  // containerEl covers the whole window, so it follows its size
  for (const el of [containerEl, previewEl, settingsEl]) observer.observe(el);
  fit(); // a covered window gets no call from the observer
}

/* Two elements to draw in, { light, dark }, each in a box that looks like
   Obsidian in that mode, whichever it is in now. The theme sets its variables on <body> and .theme-light or
   .theme-dark, and most of them are worked out on <body>, so a <div> with
   the class would keep the other mode's text and background. Each box is
   therefore a <body> element of its own, which every such rule matches;
   document.body stays the page's. Its inline style has the user's accent
   color and font size. */
function addModeBoxes(previewEl) {
  const pageBodyEl = previewEl.doc.body;
  Object.assign(previewEl.style, { display: "grid", gap: "var(--size-4-2)" });
  const addBox = (mode, name) => {
    previewEl.createDiv({ cls: "setting-item-description", text: name });
    const boxEl = previewEl.createEl("body");
    boxEl.className = pageBodyEl.className;
    boxEl.classList.remove("theme-light", "theme-dark");
    boxEl.classList.add(`theme-${mode}`);
    boxEl.style.cssText = pageBodyEl.style.cssText;
    // What app.css gives the page's body as the root of the window
    Object.assign(boxEl.style, {
      position: "relative",
      contain: "none",
      width: "auto",
      height: "auto",
      minWidth: "0",
      overflow: "hidden",
      padding: "var(--size-4-3)",
      border: "1px solid var(--background-modifier-border)",
      borderRadius: "var(--radius-m)",
    });
    return boxEl.createDiv(); // a plain element to draw in, without what themes give <body>
  };
  return { light: addBox("light", "Light mode"), dark: addBox("dark", "Dark mode") };
}

/* The rows that choose a color value: the color, or one for light and one
   for dark mode, and its strength. options:
   - value: the saved color value; null or an invalid one: the default;
   - defaultColor: the color value used without one; with it, a button on
     the heading goes back to the default. Left out: there is no default;
   - presets: id -> { name, css }, offered in a dropdown;
   - hasStrength: false leaves the strength row out (a saved one is kept);
   - modeBoxes: from addModeBoxes, where each mode's colors are read;
   - onChange(css): called with the CSS color after every change;
   - onValidity(isValid), optional: called when a text becomes no color, or
     a color again.
   css and value give the choice at any time; value is null on the default. */
class ColorSettings {
  constructor(parentEl, { value, defaultColor, presets = {}, hasStrength = true, modeBoxes, onChange, onValidity }) {
    this.presets = presets;
    this.modeBoxes = modeBoxes;
    this.onChange = onChange;
    this.onValidity = onValidity;
    this.defaultParts = colorParts(defaultColor, presets); // null: there is no default
    this.draft = colorParts(value, presets) ?? this.startParts();
    this.isSplit = this.draft.light !== this.draft.dark; // one color per mode
    this.invalidFields = new Set(); // the fields whose text is no color
    const group = new SettingGroup(parentEl).setHeading("Color");
    this.rowsEl = group.listEl;
    this.addRows(group, hasStrength);
    this.showDraft();
  }

  startParts() {
    return { ...(this.defaultParts ?? colorParts(COLOR_START)) };
  }

  get css() {
    return colorCss(this.draft, this.presets);
  }

  get isDefault() {
    return this.defaultParts !== null && colorCss(this.defaultParts, this.presets) === this.css;
  }

  get value() {
    return this.isDefault ? null : shortColorValue(this.draft);
  }

  get isValid() {
    return this.invalidFields.size === 0;
  }

  addRows(group, hasStrength) {
    if (this.defaultParts !== null) {
      group.addExtraButton((button) => {
        this.defaultButton = button;
        button.setIcon(RESET_ICON).setTooltip("Back to the default color").onClick(() => this.backToDefault());
      });
    }
    this.fields = [
      this.addField(group, "base", "Color"),
      this.addField(group, "light", "Light"),
      this.addField(group, "dark", "Dark"),
    ];
    group.addSetting((row) =>
      row.setName("Separate light and dark colors").addToggle((toggle) => {
        this.splitToggle = toggle;
        toggle.setValue(this.isSplit).onChange((isSplit) => this.setSplit(isSplit));
      })
    );
    if (!hasStrength) return;
    group.addSetting((row) =>
      row.setName("Strength").addSlider((slider) => {
        this.strengthSlider = slider;
        slider
          .setLimits(0, COLOR_FULL_STRENGTH, 1)
          .setValue(this.draft.strength)
          .setDisplayFormat((percent) => sliderText({ unit: "%" }, percent))
          .setInstant(true)
          .onChange((percent) => {
            if (percent === this.draft.strength) return;
            this.draft.strength = percent;
            this.changed();
          });
        roundSliderThumb(slider.sliderEl);
      })
    );
  }

  // One color of the draft (part: base, light or dark): the presets, a text field for any CSS color, a picker
  addField(group, part, name) {
    const field = { part };
    group.addSetting((row) => {
      field.row = row.setName(name);
      if (Object.keys(this.presets).length > 0) {
        const names = Object.entries(this.presets).map(([id, preset]) => [id, preset.name]);
        row.addDropdown((dropdown) => {
          field.presetEl = dropdown.selectEl;
          dropdown
            .addOptions({ ...Object.fromEntries(names), [CUSTOM_COLOR_ID]: "Custom" })
            // Custom starts from the preset's color, which the picker shows
            .onChange((id) => this.setColor(field, id === CUSTOM_COLOR_ID ? field.pickerEl.value : id));
        });
      }
      row.addText((text) => {
        field.textEl = text.inputEl;
        text.inputEl.style.width = COLOR_TEXT_WIDTH;
        text.inputEl.setAttribute("aria-label", `${name}: CSS color`);
        text.onChange((color) => this.setColor(field, color));
      });
      addLiveColorPicker(row, COLOR_START, (color) => this.setColor(field, color));
      field.pickerEl = row.controlEl.querySelector('input[type="color"]');
    });
    return field;
  }

  setColor(field, color) {
    const isValid = colorParts(color, this.presets) !== null;
    this.markField(field, isValid);
    if (!isValid) return;
    this.draft[field.part] = color.trim();
    if (field.part === "base") this.useBaseInBothModes();
    this.changed();
  }

  markField(field, isValid) {
    field.row.setErrorMessage(isValid ? null : INVALID_COLOR_TEXT);
    if (isValid) this.invalidFields.delete(field);
    else this.invalidFields.add(field);
    this.onValidity?.(this.isValid);
  }

  // Put the cursor in the first field whose text is no color
  focusInvalid() {
    const [field] = this.invalidFields;
    field?.textEl.focus();
  }

  useBaseInBothModes() {
    this.draft.light = this.draft.base;
    this.draft.dark = this.draft.base;
  }

  setSplit(isSplit) {
    if (isSplit === this.isSplit) return;
    this.isSplit = isSplit;
    this.useBaseInBothModes();
    this.redraw();
  }

  backToDefault() {
    this.draft = this.startParts();
    this.isSplit = this.draft.light !== this.draft.dark;
    this.redraw();
  }

  // Other rows show now: an error in a hidden one would block Save
  redraw() {
    for (const field of this.fields) this.markField(field, true);
    this.changed();
  }

  changed() {
    this.showDraft();
    this.onChange(this.css);
  }

  /* Only the rows in use are in the box, at its top: a hidden first row would
     leave the divider of the next one at the edge */
  placeFields() {
    const isUsed = ({ part }) => (part === "base") !== this.isSplit;
    const isInBox = ({ row }) => row.settingEl.parentElement === this.rowsEl;
    if (this.fields.every((field) => isInBox(field) === isUsed(field))) return; // moving a row would take its focus
    for (const { row } of this.fields) row.settingEl.remove();
    this.rowsEl.prepend(...this.fields.filter(isUsed).map(({ row }) => row.settingEl));
  }

  // Bring the rows in line with the draft; a field being typed in, or with an invalid text, keeps its text
  showDraft() {
    this.placeFields();
    for (const field of this.fields) {
      const { part, presetEl, textEl, pickerEl } = field;
      const color = this.draft[part];
      const isPreset = Object.hasOwn(this.presets, color);
      if (presetEl) presetEl.value = isPreset ? color : CUSTOM_COLOR_ID;
      textEl.toggle(!isPreset);
      if (!textEl.isActiveElement() && !this.invalidFields.has(field)) textEl.value = color;
      const resolved = resolveCssColor(this.modeBoxes[part] ?? this.rowsEl, colorCss(color, this.presets));
      if (resolved) pickerEl.value = resolved.hex;
    }
    // Hidden with `visibility`, which keeps its place and takes it out of Tab's way
    if (this.defaultButton) this.defaultButton.extraSettingsEl.style.visibility = this.isDefault ? "hidden" : "";
    // setValue calls onChange, which returns at once for the value it already has
    this.splitToggle.setValue(this.isSplit);
    this.strengthSlider?.setValue(this.draft.strength);
  }
}

/* The window for one color. Nothing reaches the plugin before Save; Cancel,
   Esc and a click outside only close it. options: those of ColorSettings
   (value, defaultColor, presets, hasStrength) and
   - title: the window's title;
   - drawPreview(boxEl): draws the sample in one of the two mode boxes and
     returns { show, release }. show(css) shows the sample in a CSS color, at
     the start and on every change; a canvas gets its numbers from
     resolveCssColor(boxEl, css). release, optional, frees what the sample
     holds outside its elements. The sample's CSS must reach only the sample;
   - onSave(value): the color value to save, null for the default;
   - removeText, onRemove: a red button that removes the thing itself. */
class ColorWindow extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
    this.samples = []; // what drawPreview returned, one per mode
  }

  onOpen() {
    const { title, drawPreview, onSave, removeText, onRemove, ...colorOptions } = this.options;
    this.titleEl.setText(title);
    const { previewEl, settingsEl } = layOutPreviewDialog(this);
    const modeBoxes = addModeBoxes(previewEl);
    this.samples = [modeBoxes.light, modeBoxes.dark].map((boxEl) => drawPreview(boxEl));
    const show = (css) => {
      for (const sample of this.samples) sample.show(css);
    };
    const settings = new ColorSettings(settingsEl, {
      ...colorOptions,
      modeBoxes,
      onChange: show,
      onValidity: (isValid) => blockSave(!isValid),
    });
    show(settings.css);

    const remove = () => {
      this.close();
      onRemove();
    };
    const save = () => {
      if (!settings.isValid) return settings.focusInvalid(); // the field says why
      this.close();
      onSave(settings.value);
    };
    const { blockSave } = addDialogButtons(this, { removeText, onRemove: onRemove ? remove : null, onSave: save });
  }

  onClose() {
    for (const sample of this.samples) sample.release?.();
    this.samples = [];
    this.contentEl.empty();
  }
}

/* A swatch on a settings row that opens the window. options: ColorWindow's;
   onSave is called after the swatch has taken the new color. */
function addColorButton(row, app, options) {
  const { title, defaultColor, presets } = options;
  let { value } = options;
  const buttonEl = row.controlEl.createEl("button", { attr: { "aria-label": title } });
  Object.assign(buttonEl.style, {
    flex: "none",
    width: "var(--size-4-8)",
    height: "var(--size-4-6)",
    padding: "0",
    border: "1px solid var(--background-modifier-border-hover)",
  });
  // Not boxShadow: Obsidian draws the ring of a focused button with it (1.16.2 app.css)
  for (const name of ["--input-shadow", "--input-shadow-hover"]) buttonEl.style.setProperty(name, "none");
  const paint = () => {
    buttonEl.style.background = colorCss(value, presets) ?? colorCss(defaultColor, presets) ?? "transparent";
  };
  paint();
  const onSave = (picked) => {
    value = picked;
    paint();
    options.onSave(picked);
  };
  buttonEl.addEventListener("click", () => new ColorWindow(app, { ...options, value, onSave }).open());
}

/* The button row: Cancel and Save, and on the left Remove, when there is
   something to remove. blockSave(isBlocked) dims Save; it still takes a
   press, so onSave can point to what is wrong. */
function addDialogButtons(modal, { removeText, onRemove, onSave }) {
  const buttonsEl = modal.modalEl.createDiv({ cls: "modal-button-container" }); // Obsidian's modal button row
  const addButton = (text, cls, onClick) => {
    const buttonEl = buttonsEl.createEl("button", { text, cls });
    buttonEl.addEventListener("click", onClick);
    return buttonEl;
  };
  if (onRemove) addButton(removeText, `${WARNING_BUTTON_CLASS} ${LEFT_BUTTON_CLASS}`, onRemove);
  addButton("Cancel", "mod-cancel", () => modal.close());
  const saveEl = addButton("Save", ACCENT_BUTTON_CLASS, onSave);
  return { blockSave: (isBlocked) => saveEl.setAttribute("aria-disabled", String(isBlocked)) };
}
// ---- end shared: preview-dialog ----

/* File types in the graph (2026-12-26): the button and the section class
   GraphFileTypesTab puts in the graph's settings panel. The rest
   of their look comes from Obsidian's own classes on them (1.15.1 app.css),
   which show the panel's buttons only while it is closed. */
const CSS_GRAPH_FILE_TYPES = () => `
.graph-controls.is-close .graph-3d-button {
  display: flex;
  margin-top: var(--size-4-2);
}

.graph-3d-section.is-collapsed > .tree-item-children {
  display: none;
}

.graph-3d-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--size-4-2);
  min-height: var(--size-4-8);
  font-size: var(--font-ui-small);
}

.graph-3d-row.is-off .graph-3d-name,
.graph-3d-row.is-off .graph-3d-color {
  opacity: 0.45;
}

.graph-3d-row .graph-3d-color {
  flex: none;
  /* The size app.css gives the colors of the panel's own Groups section */
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--background-modifier-border-hover);
  border-radius: 50%;
  box-shadow: none;
}

.graph-3d-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The edit and reset icons lie over the count and take its place while the
   pointer is on the row, so they cost the name no width. */
.graph-3d-actions {
  position: absolute;
  inset-inline-end: 0;
  display: flex;
  opacity: 0;
}

.graph-3d-row:hover .graph-3d-actions {
  opacity: 1;
}

.graph-3d-row.has-actions:hover .graph-3d-count {
  visibility: hidden;
}

/* A touch screen has no hover: the icons stay in the row, beside the count */
@media (hover: none) {
  .graph-3d-actions {
    position: static;
    opacity: 1;
  }

  .graph-3d-row.has-actions:hover .graph-3d-count {
    visibility: visible;
  }
}

.graph-3d-count {
  min-width: 4ch;
  text-align: right;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.graph-3d-buttons {
  display: flex;
  gap: var(--size-4-2);
  margin: var(--size-4-2) 0;
}

.graph-3d-buttons button {
  flex: 1;
  padding: 0 var(--size-4-2);
  font-size: var(--font-ui-small);
}
`;

/* The 3D graph's canvases fill the tab; the names' canvas lets the pointer
   through. The button rule is also in CSS_GRAPH_FILE_TYPES: each tweak works
   with the other one off. */
const CSS_GRAPH_3D = () => `
.graph-controls.is-close .graph-3d-button {
  display: flex;
  margin-top: var(--size-4-2);
}

.graph-3d-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
  transition: opacity 350ms ease-out;
}

.graph-3d-canvas.graph-3d-waiting {
  opacity: 0;
}

.graph-3d-labels {
  pointer-events: none;
}
`;

// The picture of Obsidian's own graph while it starts (Graph2dStart); without this CSS it just shows
const GRAPH2D_START_CLASS = "graph-2d-start";
const GRAPH2D_WAITING_CLASS = "graph-2d-waiting";
const CSS_GRAPH_2D_START = () => `
.${GRAPH2D_START_CLASS} {
  transition: opacity 350ms ease-out;
}

.${GRAPH2D_START_CLASS}.${GRAPH2D_WAITING_CLASS} {
  opacity: 0;
}
`;

const GRAPH_CORE = corePlugin("graph", "Graph view");

// A page of the settings with no tweak of its own: GraphSettingTab makes its rows
const FILE_TYPES_GROUP = {
  name: "File types",
  desc: "The types in the graph, their colors and their size.",
  preview: { draw: drawFileTypesSample, isShown: (plugin) => plugin.settings.graphFileTypes },
  items: [],
};

/* ---- The sample dots of the settings page and of the type's window ---- */
const GRAPH_SAMPLE_DOT_PX = 14; // a dot at 100% size
const GRAPH_SAMPLE_ITEM_WIDTH = "88px"; // holds a name such as "example.azw3" on one line

/* A dot with its name under it, as in the graph. color: a CSS color, or null
   for the theme's own, named by themeColor (as in graphThemeColorOf) and read
   from the classes the graph itself reads it from. factor: the size, 1 =
   100%. isHidden: faded as much as the graph fades a dot. */
function addSampleDot(parentEl, name, { color, themeColor, factor = 1, isHidden = false }) {
  const itemEl = parentEl.createDiv();
  Object.assign(itemEl.style, { width: GRAPH_SAMPLE_ITEM_WIDTH, textAlign: "center", opacity: isHidden ? GRAPH_FADED : "" });
  // As tall as the largest dot, so the names stay in line and still while the size changes
  const [, sizeMax] = GRAPH_SIZE_LIMITS;
  const placeEl = itemEl.createDiv();
  Object.assign(placeEl.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    height: `${(GRAPH_SAMPLE_DOT_PX * sizeMax) / 100}px`,
  });
  const dotEl = placeEl.createDiv({ cls: color ? "" : `graph-view ${GRAPH3D_COLOR_CLASSES[themeColor]}` });
  const size = `${GRAPH_SAMPLE_DOT_PX * factor}px`;
  Object.assign(dotEl.style, { width: size, height: size, borderRadius: "50%", backgroundColor: color ?? "currentColor" });
  const nameEl = itemEl.createDiv({ cls: `graph-view ${GRAPH3D_COLOR_CLASSES.text}`, text: name });
  Object.assign(nameEl.style, { fontSize: "var(--font-ui-smaller)", lineHeight: "var(--line-height-tight)", overflowWrap: "anywhere" });
}

// Several dots side by side, on as many rows as they need
function addSampleDots(parentEl) {
  const dotsEl = parentEl.createDiv();
  Object.assign(dotsEl.style, { display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "var(--size-4-2)" });
  return dotsEl;
}

const GRAPH_SAMPLE_FILES = 6; // file names in a type's sample, one per ending

// A type in a window's preview: its dot, and under it a file for each ending. color: a CSS color
function addKindSample(parentEl, { name, endings, color }) {
  addSampleDot(addSampleDots(parentEl), name, { color });
  if (endings.length === 0) return;
  const filesEl = addSampleDots(parentEl);
  filesEl.style.marginTop = "var(--size-4-3)";
  for (const ending of endings.slice(0, GRAPH_SAMPLE_FILES)) addSampleDot(filesEl, `example.${ending}`, { color });
}

// The example of the File types page: a dot of every type, as the graph would draw it now
function drawFileTypesSample(plugin, sampleEl) {
  const dotsEl = addSampleDots(sampleEl);
  const refresh = () => {
    const { choices } = plugin.graphFileTypes;
    dotsEl.empty();
    for (const kind of graphKindsOf(choices)) {
      addSampleDot(dotsEl, kind.name, {
        color: graphKindCss(kind, choices),
        themeColor: graphThemeColorOf(kind),
        factor: GRAPH_UNSIZED_KINDS.has(kind.id) ? 1 : (choices.fileSize ?? GRAPH_SIZE_DEFAULT) / 100,
        isHidden: isGraphKindHidden(kind, choices),
      });
    }
  };
  return { refresh };
}

/* The made-up graph of the Graph page: its dots, as [path, type, place, paths
   it links to]. type is the graph engine's (above GRAPH_CHOICES_KEY); place
   is x, y, z within GRAPH_SAMPLE_RADIUS, and the 2D graph leaves out z. */
const GRAPH_SAMPLE_LONG_NAME = "How to plan a week of simple meals for a family of four without spending the whole Sunday on it"; // longer than any "Length of names"
const GRAPH_SAMPLE_DOTS = [
  [`${GRAPH_SAMPLE_LONG_NAME}.md`, "", [0, 0, 0], ["Trip.md", "Recipes.md", "Reading.md", "Budget.md", "#ideas"]],
  ["Trip.md", "", [-52, 26, 30], ["map.pdf", "beach.jpg", "Packing list"]],
  ["Recipes.md", "", [50, 30, -34], ["cake.jpg", "soup.mp4", "#ideas"]],
  ["Reading.md", "", [42, -38, 38], ["novel.epub", "article.pdf"]],
  ["Budget.md", "", [-40, -42, -36], ["costs.xlsx", "plan.canvas"]],
  ["#ideas", "tag", [4, 60, 14], []],
  ["Packing list", "unresolved", [-94, 14, 10], []],
  ["map.pdf", "attachment", [-82, 52, 6], []],
  ["beach.jpg", "attachment", [-46, 66, 52], []],
  ["cake.jpg", "attachment", [60, 68, -20], []],
  ["soup.mp4", "attachment", [94, 22, -8], []],
  ["novel.epub", "attachment", [88, -34, 22], []],
  ["article.pdf", "attachment", [44, -78, 10], []],
  ["costs.xlsx", "attachment", [-84, -38, -14], []],
  ["plan.canvas", "attachment", [-36, -84, -12], []],
];
const GRAPH_SAMPLE_RADIUS = 100;
const GRAPH_SAMPLE_WIDTH = 240; // px of each of the two pictures
const GRAPH_SAMPLE_WIDTH_MIN = 90; // with less room for each, they go under each other
const GRAPH_SAMPLE_HEIGHT = 180;
const GRAPH_SAMPLE_SMALL_HEIGHT = 98; // of the small version, where the pictures are wider instead
const GRAPH_SAMPLE_SMALL_WIDTH_MAX = 300;
const GRAPH_SAMPLE_TURN_PER_MS = 0.0002; // radians: once around in half a minute
const GRAPH_SAMPLE_TURN_DEMO_MS = 700; // how long the arrow key is "held" after the turn speed changed
const GRAPH_SAMPLE_ZOOM_DEMO_MS = 800; // how long the example stays zoomed in after the zoom speed changed
const GRAPH_SAMPLE_RIBBON_WIDTH = 44; // px

/* The example of the Graph page: the same small graph in 2D and, while the 3D
   graph is on, in 3D, and a piece of the ribbon with the graph's button. With
   file types on, its dots go through the user's own choices, as in a real
   graph (shapeGraphData).

   The small version, for a scrolled page (shrink), is a low row: wide
   pictures with their names in a corner, the ribbon and the long name, so
   every setting still has its place in it.

   The two speeds have nothing to show in a still picture, so a change of one
   plays a short move at the new speed (playDemos), as the arrow key or one
   step of the wheel would make in the graph.

   The 3D picture is drawn by the 3D graph's own painter and camera, without
   its layout and pointer code: the places are fixed. Its dots have no names,
   which are too large for a picture this small (2026-12-30). Each refresh draws both
   at once, so they are there also in a covered window, which gets no
   animation frames; the slow turn needs them and waits until they come. */
class GraphSample {
  constructor(plugin, parentEl) {
    this.plugin = plugin;
    this.width = GRAPH_SAMPLE_WIDTH; // of each picture now (shrink)
    this.height = GRAPH_SAMPLE_HEIGHT;
    this.captionEls = []; // the lines under the pictures
    this.captionHeight = 0; // px, set by measureCaptions
    this.captionPadding = 0;
    this.cornerEls = []; // the same names in the pictures' corners, in the small version
    this.el = parentEl.createDiv();
    Object.assign(this.el.style, { display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "var(--size-4-4)" });
    this.addRibbon();
    this.flat = this.addPicture("2D graph");
    this.deep = this.addPicture("3D graph");
    this.nameLineEl = this.el.createDiv({ cls: "setting-item-description" });
    Object.assign(this.nameLineEl.style, { width: "100%", textAlign: "center" });
    this.camera = new Graph3dCamera();
    this.nodes = new Map(); // path -> its Graph3dNode, kept from one refresh to the next
    // What Graph3dNode reads of a graph's renderer
    this.renderer = {
      camera: this.camera,
      colors: null, // set by every refresh, as tuning
      tuning: null,
      fNodeSizeMult: 1,
      nodeScale: 1,
      getHighlightNode: () => null,
    };
    this.painter = null; // made when the 3D picture is first drawn
    this.look = null; // what the painter draws (Graph3dPainter.draw)
    this.shownDots = null; // the dots of the last refresh
    this.lastTuning = { ...plugin.graph3d.tuning }; // as it was at the last refresh
    this.isFaded = false; // one dot lit and the rest faded, as under the pointer in the graph
    this.turnDemoMs = 0; // what is left of the move that shows the turn speed
    this.zoomDemoMs = 0; // and the zoom speed
    this.frame = null; // { win, id } of the frame asked for
    this.lastTime = 0; // of the last frame, or 0
  }

  addPicture(name) {
    const boxEl = this.el.createDiv();
    boxEl.style.position = "relative";
    const canvas = boxEl.createEl("canvas");
    Object.assign(canvas.style, {
      display: "block",
      width: `${GRAPH_SAMPLE_WIDTH}px`,
      height: `${GRAPH_SAMPLE_HEIGHT}px`,
      borderRadius: "var(--radius-m)",
    });
    const nameEl = boxEl.createDiv({ cls: "setting-item-description", text: name });
    nameEl.style.textAlign = "center";
    this.captionEls.push(nameEl);
    const cornerEl = boxEl.createDiv({ cls: "setting-item-description", text: name });
    Object.assign(cornerEl.style, { position: "absolute", top: "0", left: "var(--size-4-2)", opacity: "0", pointerEvents: "none" });
    this.cornerEls.push(cornerEl);
    return { boxEl, canvas };
  }

  // The button of Obsidian's own graph, then ours: only a picture, a click does nothing
  addRibbon() {
    const boxEl = this.el.createDiv();
    const stripEl = boxEl.createDiv();
    this.ribbonEl = stripEl;
    Object.assign(stripEl.style, {
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: "var(--size-4-1)",
      boxSizing: "border-box",
      width: `${GRAPH_SAMPLE_RIBBON_WIDTH}px`,
      height: `${GRAPH_SAMPLE_HEIGHT}px`,
      paddingTop: "var(--size-4-2)",
      borderRadius: "var(--radius-m)",
      backgroundColor: "var(--ribbon-background)",
      pointerEvents: "none",
    });
    const addButton = (icon) => {
      const buttonEl = stripEl.createDiv({ cls: "clickable-icon side-dock-ribbon-action" });
      setIcon(buttonEl, icon);
      return buttonEl;
    };
    addButton(GRAPH_CORE_ICON);
    this.ribbonButtonEl = addButton(GRAPH3D_ICON);
    const nameEl = boxEl.createDiv({ cls: "setting-item-description", text: "Ribbon" });
    nameEl.style.textAlign = "center";
    this.captionEls.push(nameEl);
  }

  // The height and the space above of the lines under the pictures, as the theme has them
  measureCaptions() {
    for (const captionEl of this.captionEls) Object.assign(captionEl.style, { height: "", paddingTop: "" });
    this.captionHeight = this.captionEls[0].offsetHeight;
    this.captionPadding = parseFloat(this.el.win.getComputedStyle(this.captionEls[0]).paddingTop) || 0;
  }

  /* Lay the example out between its full size (share 0) and the small
     version (1), and draw the pictures anew in that size (keepInView) */
  shrink(share) {
    const pictureCount = this.plugin.settings.graph3d ? 2 : 1;
    const gap = parseFloat(this.el.win.getComputedStyle(this.el).columnGap) || 0;
    // What the row leaves beside the ribbon; rounded down, or the last picture
    // would go to the next line
    // On mobile its name can be wider than the ribbon itself
    const ribbonWidth = Platform.isMobile ? Math.ceil(this.ribbonEl.parentElement.getBoundingClientRect().width) : GRAPH_SAMPLE_RIBBON_WIDTH;
    // Not clientWidth: it is rounded to whole px, up as well, and on a screen
    // scaled to 175% that sent the 3D picture to the next line
    const rowWidth = this.el.getBoundingClientRect().width;
    const room = Math.floor((rowWidth - ribbonWidth) / pictureCount - gap);
    const smallWidth = Math.min(GRAPH_SAMPLE_SMALL_WIDTH_MAX, room);
    // On a narrow page a little less wide, so they stay beside each other also
    // at full size
    const fullWidth = room >= GRAPH_SAMPLE_WIDTH_MIN ? Math.min(GRAPH_SAMPLE_WIDTH, room) : GRAPH_SAMPLE_WIDTH;
    this.width = sizeBetween(fullWidth, smallWidth, share);
    this.height = sizeBetween(GRAPH_SAMPLE_HEIGHT, GRAPH_SAMPLE_SMALL_HEIGHT, share);
    for (const { canvas } of [this.flat, this.deep]) {
      Object.assign(canvas.style, { width: `${this.width}px`, height: `${this.height}px` });
    }
    this.ribbonEl.style.height = `${this.height}px`;
    this.el.style.rowGap = `${sizeBetween(gap, gap / 4, share)}px`;
    if (share === 0) this.measureCaptions();
    for (const captionEl of this.captionEls) {
      captionEl.style.height = share === 0 ? "" : `${sizeBetween(this.captionHeight, 0, share)}px`;
      if (share > 0) captionEl.style.paddingTop = `${sizeBetween(this.captionPadding, 0, share)}px`;
      captionEl.style.opacity = String(Math.max(0, 1 - 2 * share)); // gone by half the way
    }
    // Then the names come up in the corners
    for (const cornerEl of this.cornerEls) cornerEl.style.opacity = String(Math.max(0, 2 * share - 1));
    if (this.shownDots === null) return;
    this.drawFlat(this.shownDots);
    if (!this.plugin.settings.graph3d) return;
    this.sendDots(this.shownDots);
    this.drawDeep();
  }

  refresh() {
    const read = graphColorReader();
    this.colors = readGraphThemeColors(this.el, read);
    this.background = read(this.el.win.getComputedStyle(this.el).getPropertyValue("--background-primary"), 1).rgb;
    this.pixelRatio = Math.min(this.el.win.devicePixelRatio || 1, GRAPH3D_MAX_PIXEL_RATIO);
    this.renderer.colors = this.colors;
    const dots = this.dots();
    this.shownDots = dots;
    this.drawFlat(dots);
    const isMotionOk = !this.el.win.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.followTuning(isMotionOk);
    this.ribbonButtonEl.toggle(this.plugin.graph3d.wantsRibbonButton());
    const isDeepOn = this.plugin.settings.graph3d;
    this.deep.boxEl.toggle(isDeepOn);
    this.nameLineEl.toggle(isDeepOn);
    // A frame already asked for stays, or a slider dragged without a stop would hold the picture still
    if (!isDeepOn || !isMotionOk || this.frame?.win !== this.el.win) this.stopTurning();
    if (!isDeepOn) return;
    this.sendDots(dots);
    this.showNameLength();
    this.drawDeep();
    if (isMotionOk && this.frame === null) this.askFrame();
  }

  // A long name as the graph cuts it, under the pictures
  showNameLength() {
    const { nameLength } = this.plugin.graph3d.tuning;
    this.nameLineEl.setText(`A long name: ${graph3dShortName(GRAPH_SAMPLE_LONG_NAME, nameLength)}`);
  }

  // The dots and links of the 3D picture, as seen by the camera now
  drawDeep() {
    const { distance } = this.camera.now;
    this.look.haze = [distance - GRAPH_SAMPLE_RADIUS, distance + GRAPH_SAMPLE_RADIUS * 1.3]; // as in Graph3dRenderer.draw
    this.painter.draw(this.look);
  }

  /* Fade the picture once the strength of what is not lit was changed, until
     another setting of the graph is; and start the move that shows a speed */
  followTuning(isMotionOk) {
    const { tuning } = this.plugin.graph3d;
    if (isMotionOk && tuning.turnSpeed !== this.lastTuning.turnSpeed) this.turnDemoMs = GRAPH_SAMPLE_TURN_DEMO_MS;
    if (isMotionOk && tuning.zoomSpeed !== this.lastTuning.zoomSpeed) this.zoomDemoMs = GRAPH_SAMPLE_ZOOM_DEMO_MS;
    if (tuning.unlitStrength !== this.lastTuning.unlitStrength) this.isFaded = true;
    else if (!isSameTuning(tuning, this.lastTuning)) this.isFaded = false;
    this.lastTuning = { ...tuning };
    this.renderer.tuning = tuning;
  }

  // The dots as the graph would show them now: { node, color, radius, place, links }, links as the dots at their other end
  dots() {
    const { settings, graphFileTypes } = this.plugin;
    const nodes = Object.fromEntries(
      GRAPH_SAMPLE_DOTS.map(([path, type, , targets]) => [path, { type, links: Object.fromEntries(targets.map((id) => [id, true])) }])
    );
    const shaped = settings.graphFileTypes ? graphFileTypes.shape({ nodes }, this.el) : { nodes };
    const sizeFactor = settings.graphFileTypes ? (id, type) => graphSizeFactor(id, type, graphFileTypes.choices) : () => 1;
    const dots = new Map();
    for (const [path, type, place] of GRAPH_SAMPLE_DOTS) {
      if (!Object.hasOwn(shaped.nodes, path)) continue; // of a hidden type
      const node = this.nodes.get(path) ?? new Graph3dNode(this.renderer, path, type);
      this.nodes.set(path, node);
      node.color = shaped.nodes[path].color ?? null;
      dots.set(path, { node, color: node.getFillColor(), radius: node.getSize() * sizeFactor(path, type), place, links: [] });
    }
    for (const [path, , , targets] of GRAPH_SAMPLE_DOTS) {
      if (dots.has(path)) dots.get(path).links = targets.filter((id) => dots.has(id)).map((id) => dots.get(id));
    }
    return [...dots.values()];
  }

  // Set a canvas's size in device pixels, which also clears it
  sizeCanvas(canvas) {
    canvas.width = Math.round(this.width * this.pixelRatio);
    canvas.height = Math.round(this.height * this.pixelRatio);
  }

  drawFlat(dots) {
    const { canvas } = this.flat;
    this.sizeCanvas(canvas);
    const context = canvas.getContext("2d");
    context.fillStyle = graphHexOf({ rgb: this.background });
    context.fillRect(0, 0, canvas.width, canvas.height);
    // The graph's units, with y up as in the 3D picture and some room at the edges
    // On a phone the picture can be narrower than it is tall
    const shownSize = Platform.isMobile ? Math.min(canvas.width, canvas.height) : canvas.height;
    const scale = shownSize / 2 / (GRAPH_SAMPLE_RADIUS * 1.05);
    context.setTransform(scale, 0, 0, -scale, canvas.width / 2, canvas.height / 2);
    context.lineWidth = this.pixelRatio / scale;
    context.strokeStyle = graphHexOf(this.colors.line);
    context.globalAlpha = this.colors.line.a;
    context.beginPath();
    for (const { place, links } of dots) {
      for (const target of links) {
        context.moveTo(place[0], place[1]);
        context.lineTo(target.place[0], target.place[1]);
      }
    }
    context.stroke();
    for (const { place, radius, color } of dots) {
      context.beginPath();
      context.arc(place[0], place[1], radius, 0, 2 * Math.PI);
      // The background first: a line ends at the edge of its dot, also of a see-through one
      context.globalAlpha = 1;
      context.fillStyle = graphHexOf({ rgb: this.background });
      context.fill();
      context.globalAlpha = color.a;
      context.fillStyle = graphHexOf(color);
      context.fill();
    }
  }

  // Put the dots on the graphics card and set up how they are seen
  sendDots(dots) {
    const { camera, background, colors } = this;
    const { canvas } = this.deep;
    this.sizeCanvas(canvas);
    if (this.painter === null) this.buildPainter(canvas);
    this.painter.reserveDots(dots.length);
    const length = this.painter.textureRows * GRAPH3D_TEXTURE_WIDTH * 4;
    const places = new Float32Array(length);
    const looks = new Uint8Array(length);
    const links = [];
    const focus = this.isFaded ? dots.findIndex((dot) => dot.links.length > 0) : -1; // -1 too when no dot has links
    dots.forEach((dot, index) => {
      const { place, radius, color, links: targets } = dot;
      places.set([...place, radius], index * 4);
      writeSolidColor(looks, index * 4, color, background);
      if (index === focus || dots[focus]?.links.includes(dot)) looks[index * 4 + 3] = 255; // lit
      for (const target of targets) links.push(index, dots.indexOf(target));
    });
    this.painter.sendPlaces(places);
    this.painter.sendLooks(looks);
    this.painter.setLinks(new Uint32Array(links), new Uint32Array(0));
    camera.resize(canvas.width, canvas.height);
    camera.fit({ center: [0, 0, 0], radius: GRAPH_SAMPLE_RADIUS });
    if (this.look === null) camera.jumpToGoal();
    if (this.zoomDemoMs > 0) camera.zoom(Math.pow(GRAPH3D_ZOOM_PER_NOTCH, -this.renderer.tuning.zoomSpeed));
    this.look = {
      camera,
      sizeScale: 1,
      fade: focus === -1 ? 0 : 1,
      focus,
      haze: null, // set for each frame (drawDeep)
      background,
      colors,
      lineWidth: this.pixelRatio,
      hasArrows: false,
      tuning: this.plugin.graph3d.tuning,
    };
  }

  buildPainter(canvas) {
    this.painter = new Graph3dPainter(canvas);
    // As in Graph3dRenderer: the system can take the graphics card away and give it back empty
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      if (this.painter === null) return;
      this.painter.buildPrograms();
      this.refresh();
    });
  }

  askFrame() {
    const { win } = this.el;
    this.frame = { win, id: win.requestAnimationFrame((time) => this.turn(time)) };
  }

  turn(time) {
    const ms = this.lastTime === 0 ? 0 : Math.min(50, time - this.lastTime);
    this.lastTime = time;
    this.camera.turn(GRAPH_SAMPLE_TURN_PER_MS * ms, 0);
    this.playDemos(ms);
    this.camera.advance(ms);
    this.drawDeep();
    this.askFrame();
  }

  // Turn as an arrow key held for a moment does; stay one step of the wheel nearer (sendDots), then go back
  playDemos(ms) {
    const turnMs = Math.min(ms, this.turnDemoMs);
    this.turnDemoMs -= turnMs;
    this.camera.turn(turnMs * GRAPH3D_TURN_PER_KEY_MS * this.renderer.tuning.turnSpeed, 0);
    if (this.zoomDemoMs === 0) return;
    this.zoomDemoMs = Math.max(0, this.zoomDemoMs - ms);
    if (this.zoomDemoMs === 0) this.camera.fit({ center: [0, 0, 0], radius: GRAPH_SAMPLE_RADIUS });
  }

  stopTurning() {
    this.frame?.win.cancelAnimationFrame(this.frame.id);
    this.frame = null;
    this.lastTime = 0;
  }

  release() {
    this.stopTurning();
    this.painter?.destroy();
    this.painter = null;
  }
}

function drawGraphSample(plugin, sampleEl) {
  const sample = new GraphSample(plugin, sampleEl);
  return { refresh: () => sample.refresh(), release: () => sample.release(), shrink: (share) => sample.shrink(share) };
}

/* The most names one can ask for. Measured with 200 on 1,687 dots while
   turning and zooming (2026-12-30, Obsidian 1.16.2, Radeon 890M, 1890 x 1526
   pixels): 120 frames a second, the screen's limit, and 2.5 ms a frame for
   the names in 95% of frames; their pictures took up to 12 MB. */
const GRAPH3D_NAMES_LIMIT = 200;

const GROUPS = [
  {
    name: "Graph",
    desc: "The 3D graph, and file types in both graphs.",
    preview: { draw: drawGraphSample, stays: true },
    items: [
      {
        key: "graph3d",
        heading: "Look and controls",
        name: "3D graph",
        short: "The graph view in three dimensions, global and local.",
        desc: [
          "Opens from the ribbon button, or with the commands Open 3D graph and Open local 3D graph.",
          "",
          "It has the panel of the 2D graph and shares its settings: filters, groups, display, forces, time-lapse.",
          "",
          "Moving around:",
          "Drag to turn, right-drag or Shift + drag to move, wheel to zoom towards the pointer. Arrow keys turn, + and - zoom.",
          "Click a dot to open it, Shift + click to fly to it, drag it to pull it. Double-click an empty spot to see everything.",
          "",
          "The settings below are for the 3D graph only.",
        ],
        requires: [GRAPH_CORE],
        css: CSS_GRAPH_3D,
        sliders: [
          {
            key: "graphNameCount",
            name: "Names at once",
            desc: [
              "How many names show at the same time, at most.",
              "",
              "The nearest dots come first, and a name that would cover another is left out. When names appear as you zoom in is set by Text fade threshold in the graph's own panel.",
            ],
            default: 70,
            unit: "names",
            min: 10,
            max: GRAPH3D_NAMES_LIMIT,
            step: 10,
          },
          {
            key: "graphNameLength",
            name: "Length of names",
            desc: [
              "A longer name is cut and ends in three dots.",
              "",
              "The dot under the pointer always shows its whole name.",
              "",
              "The line under the example shows a long name cut to this length. In the small picture it gets at most 36 letters.",
            ],
            default: 36,
            unit: "letters",
            min: 10,
            max: 80,
            step: 2,
          },
          {
            key: "graphLinkStrength",
            name: "Link opacity",
            desc: [
              "How strongly the lines between dots are drawn: lower is fainter.",
              "",
              "It changes only how links look, not how they pull. The pull is Link force in the graph's own panel, shared with the 2D graph.",
            ],
            default: 50,
            unit: "%",
            min: 5,
            max: 100,
            step: 5,
          },
          {
            key: "graphUnlitStrength",
            name: "Strength of what is not lit",
            desc: [
              "What stays of the other dots, links and names while some are lit: the dot under the pointer with its neighbours, or a folder of the file explorer.",
              "",
              "At 0% they disappear, at 100% nothing fades. The example shows one lit dot while you change this.",
            ],
            default: 12,
            unit: "%",
            min: 0,
            max: 100,
            step: 1,
          },
          {
            key: "graphDepthFade",
            name: "Fade with distance",
            desc: ["How much of their color the farthest dots and links lose, so near and far are easy to tell apart.", "", "At 0% all are equally clear."],
            default: 70,
            unit: "%",
            min: 0,
            max: 100,
            step: 5,
          },
          {
            key: "graphTurnSpeed",
            name: "Turn speed",
            desc: [
              "How far the graph turns when you drag an empty spot or hold an arrow key.",
              "",
              "The example turns for a moment while you change this, as if you held an arrow key.",
            ],
            default: 100,
            unit: "%",
            min: 20,
            max: 300,
            step: 10,
          },
          {
            key: "graphZoomSpeed",
            name: "Zoom speed",
            desc: [
              "How far one step of the wheel zooms, and how fast + and - do.",
              "",
              "Zooming with two fingers always follows the fingers.",
              "",
              "The example zooms in by one step of the wheel while you change this, then goes back.",
            ],
            default: 100,
            unit: "%",
            min: 20,
            max: 300,
            step: 10,
          },
        ],
      },
      {
        key: "graphRibbonButton",
        heading: "Opening it",
        name: "Ribbon button",
        short: "A button in the ribbon that opens the 3D graph.",
        desc: ["It is there while the 3D graph is on. The commands Open 3D graph and Open local 3D graph work without it."],
        requires: [GRAPH_CORE],
      },
      {
        key: "graphFileTypes",
        heading: "Both graphs",
        name: "File types in the graph",
        short: "Show, hide and color each kind of file in the graph view.",
        desc: [
          "Adds a File types section to the graph's own settings, after Filters, and a button beside the gear that opens it.",
          "",
          "Per kind (notes, canvas, images, PDF, audio and video, tags... and the ones you add):",
          "Show or hide it, pick its color, see how many there are. Add file type makes a kind from any file endings.",
          "",
          "For all files: the size of their dots, and hiding what is left without links.",
          "",
          "Pointing at a folder in the file list lights its dots and fades the rest; at a file, the file and what it is linked to. Pointing at a dot marks its folders in the file list.",
          "",
          "GPU link rendering draws all links in one call on the graphics card, for a smoother large graph.",
          "",
          "The Color groups switch turns the colors of your groups off, so every dot shows its file type (also a command).",
          "",
          "The same choices are in the File types tab of these settings.",
        ],
        requires: [GRAPH_CORE],
        css: CSS_GRAPH_FILE_TYPES,
      },
      {
        key: "graph2dSmoothStart",
        heading: "2D graph",
        endsExample: true,
        name: "Smooth start of the 2D graph",
        short: "The graph fades in once its dots have spread out.",
        desc: [
          "Obsidian shows its own graph, global or local, before the dots have moved apart: they stand in a clump for a moment, then spread while the view zooms out.",
          "",
          "On:",
          "The graph stays empty for up to a second, then fades in with its dots already spread, at the zoom it was left at. A new local graph that would not fit starts zoomed out.",
          "",
          "A click, the wheel or a key shows it at once. The layout itself does not change.",
        ],
        requires: [GRAPH_CORE],
        css: CSS_GRAPH_2D_START,
      },
    ],
  },
  FILE_TYPES_GROUP,
];

const ITEMS = GROUPS.flatMap((group) => group.items);

// Default value of every settings key: a toggle is on unless its item says `default: false`
const DEFAULTS = Object.fromEntries([
  ...ITEMS.map((item) => [item.key, item.default !== false]),
  ...ITEMS.flatMap((item) => subSettings(item).map((sub) => [sub.key, sub.default])),
  [DISABLED_COMMANDS_KEY, []],
]);

/* Put right the saved values a setting cannot have (data.json changed by
   hand, or by another version): a number out of range goes to the nearest
   limit, anything else of the wrong type to the default */
function cleanSettings(settings) {
  for (const item of ITEMS) {
    if (typeof settings[item.key] !== "boolean") settings[item.key] = DEFAULTS[item.key];
    for (const { key, min, max } of item.sliders ?? []) {
      const saved = settings[key];
      settings[key] = Number.isFinite(saved) ? Math.max(min, Math.min(max, saved)) : DEFAULTS[key];
    }
  }
  return settings;
}

/* Valid settings from raw saved data: data.json, an export or a backup.
   Works on a copy and never throws; what cannot be used gets its default. */
function settingsFrom(raw) {
  const data = withRightTypes(raw);
  if (GRAPH_CHOICES_KEY in data) data[GRAPH_CHOICES_KEY] = cleanGraphChoices(data[GRAPH_CHOICES_KEY]);
  return cleanSettings(Object.assign(freshDefault(DEFAULTS), data));
}

const GROUPS_HEADING = "Settings"; // the title above the groups on the first settings page
const REPO_URL = "https://github.com/tbularca/obsidian-3d-graph";

const STYLE_ID_PREFIX = "obsidian-3d-graph-"; // id of a tweak's <style> = prefix + its key

// What the reset-all window says above the list of changes (TweaksSettingTab.askResetAll)
const RESET_ALL_TEXT =
  "Every toggle and slider goes back to its default, and so do the file types: the list, colors, hidden kinds and file size. The current settings are backed up first; Restore an earlier version brings them back.";

// The explanation on the first row of the File types page (describeRow); its first line is the one shown
const FILE_TYPES_DESC = [
  "The same choices as in the graph's own panel, for the 2D and the 3D graph.",
  "",
  "Each type:",
  "The toggle shows or hides it in the graph.",
  "The color is the one of its dots: any CSS color, one for both modes or one each for light and dark, and its strength. While its window is open, the open graphs show the color too; Cancel takes it back.",
  "Notes, tags and missing notes start in the theme's own color.",
  "The pencil edits a type and the bin removes it. Notes, other files, tags and missing notes are always there.",
  "",
  "File endings:",
  "An ending belongs to one type: given to another, it moves there. The longest one counts, so drawio.svg goes before svg.",
  "The ending md is always Notes. An ending no type has falls under Other files.",
  "",
  "Reset:",
  "Reset in the graph's panel, or Reset all settings here, brings the common types back: added ones go, and so do your colors.",
];

/* The settings. Their File types page holds the choices of the graph's own
   panel, for changing them with no graph open. */
class GraphSettingTab extends TweaksSettingTab {
  // Called on every step of a slider, before it is saved: the open 3D graphs follow at once, like the example
  refreshPreview() {
    this.plugin.graph3d.applyTuning();
    super.refreshPreview();
  }

  groupValue(group) {
    if (group !== FILE_TYPES_GROUP) return super.groupValue(group);
    if (!this.plugin.settings.graphFileTypes) return "Off";
    return `${graphKindsOf(this.plugin.graphFileTypes.choices).length} types`;
  }

  groupBoxes(group) {
    if (group !== FILE_TYPES_GROUP) return super.groupBoxes(group);
    const isOn = () => this.plugin.settings.graphFileTypes;
    const kinds = graphKindsOf(this.plugin.graphFileTypes.choices);
    return [
      { type: "group", id: "types-off", visible: () => !isOn(), items: [this.turnOnRow()] },
      { type: "group", id: "types-add", heading: "New types", visible: isOn, items: [this.addTypeRow()] },
      { type: "group", id: "types", heading: "Types", visible: isOn, items: kinds.map((kind) => this.kindRow(kind)) },
      {
        type: "group",
        id: "types-options",
        heading: "Options",
        visible: isOn,
        items: [this.sizeRow(), ...GRAPH_SWITCHES.map((option) => this.switchRow(option))],
      },
    ];
  }

  turnOnRow() {
    return {
      id: "types-turn-on",
      name: "File types in the graph is off",
      desc: "Turn it on to choose the types and their colors.",
      render: (row) => {
        row.addButton((button) =>
          button.setButtonText("Turn on").onClick(async () => {
            await this.setAndSave("graphFileTypes", true);
            this.update();
          })
        );
      },
    };
  }

  addTypeRow() {
    return {
      id: "types-add-type",
      name: "Your own file types",
      desc: shortText(undefined, FILE_TYPES_DESC),
      render: (row) => {
        this.describeRow(row, undefined, FILE_TYPES_DESC);
        row.addButton((button) => button.setButtonText("Add file type").onClick(() => this.plugin.graphFileTypes.editKind(null)));
      },
    };
  }

  /* The texts of a type's row: its endings on the line. With several, the
     info button lists them all, since the line can be long; what the
     controls do is the same for every type, so FILE_TYPES_DESC says it. */
  kindTexts({ short = "No file endings: other types have taken them.", endings }) {
    if (endings.length === 0) return { short, desc: [short] };
    const list = endings.map((ending) => `.${ending}`).join(" ");
    return { short: list, desc: endings.length > 1 ? ["File endings:", list] : [list] };
  }

  kindRow(kind) {
    const { short, desc } = this.kindTexts(kind);
    return {
      id: `type-${kind.id}`,
      name: kind.name,
      desc: short,
      render: (row) => {
        this.describeRow(row, short, desc);
        this.addKindControls(row, kind);
        const { graphFileTypes } = this.plugin;
        // The color picked on this row, not the one a type of the user's own has from its window
        const hasPickedColor = () => {
          const { [kind.id]: picked } = graphFileTypes.choices.colors ?? {};
          return colorParts(picked) !== null && colorCss(picked) !== colorCss(kind.color);
        };
        return this.addResetArrow(row, `Reset the color of ${kind.name} to its default`, hasPickedColor, () => graphFileTypes.setColor(kind, null));
      },
    };
  }

  addKindControls(row, kind) {
    const { graphFileTypes } = this.plugin;
    const { choices } = graphFileTypes;
    if (graphOwnKinds(choices).includes(kind)) {
      row.addExtraButton((button) => button.setIcon("pencil").setTooltip("Edit").onClick(() => graphFileTypes.editKind(kind)));
      row.addExtraButton((button) => button.setIcon("trash-2").setTooltip("Remove").onClick(() => graphFileTypes.removeKind(kind)));
    }
    addColorButton(row, this.app, graphFileTypes.colorOptions(kind));
    row.addToggle((toggle) =>
      toggle
        .setTooltip("Shown in the graph")
        .setValue(!isGraphKindHidden(kind, choices))
        .onChange(() => graphFileTypes.toggleKind(kind))
    );
  }

  sizeRow() {
    return {
      id: "types-size",
      name: GRAPH_SIZE_OPTION.name,
      desc: GRAPH_SIZE_OPTION.tip,
      render: (row) => {
        const { graphFileTypes } = this.plugin;
        this.describeRow(row, GRAPH_SIZE_OPTION.tip, GRAPH_SIZE_OPTION.desc);
        row.addSlider((slider) => {
          roundSliderThumb(slider.sliderEl);
          slider
            .setLimits(...GRAPH_SIZE_LIMITS)
            .setValue(graphFileTypes.choices.fileSize ?? GRAPH_SIZE_DEFAULT)
            .setDisplayFormat((value) => sliderText({ unit: "%" }, value))
            .setInstant(true)
            .onChange((value) => {
              graphFileTypes.change({ fileSize: value });
              this.refreshPreview();
              this.refreshResetArrows();
            });
        });
        const isChanged = () => (graphFileTypes.choices.fileSize ?? GRAPH_SIZE_DEFAULT) !== GRAPH_SIZE_DEFAULT;
        return this.addResetArrow(row, `Reset ${GRAPH_SIZE_OPTION.name} to its default`, isChanged, () => {
          graphFileTypes.change({ fileSize: GRAPH_SIZE_DEFAULT });
          this.update(); // change() leaves the page alone for a slider
        });
      },
    };
  }

  switchRow(option) {
    const short = option.short ?? option.tip;
    return {
      id: `types-switch-${option.key}`,
      name: option.name,
      desc: short,
      render: (row) => {
        const { graphFileTypes } = this.plugin;
        this.describeRow(row, short, option.desc);
        row.addToggle((toggle) =>
          toggle.setValue(isGraphSwitchOn(option, graphFileTypes.choices)).onChange((isOn) => graphFileTypes.setSwitch(option, isOn))
        );
      },
    };
  }
}

module.exports = class Graph3dPlugin extends Plugin {
  // Start: load the settings, then set up every tweak
  async onload() {
    this.setUpSettings(await this.loadData());
    this.styleEls = new Map(); // key -> <style>, only for tweaks that are on

    this.applyCss();
    this.addPaletteCommands();
    this.styledTooltips = new StyledTooltips(this); // the settings' info tooltips use it
    // File types in the graph: a panel section and a button in every graph tab, on from apply() below
    this.graphFileTypes = new GraphFileTypes(this);
    this.graph3d = new Graph3dViews(this); // the view types must exist before Obsidian restores the tabs
    this.graph3d.placeRibbonButton();
    this.graph2dStarts = new Graph2dStarts(this);
    this.graph2dStarts.setEnabled(this.settings.graph2dSmoothStart); // before Obsidian restores the tabs
    // After the file types and the commands: the settings list them as soon as the tab is added
    this.addSettingTab((this.settingTab = new GraphSettingTab(this.app, this)));
    /* Last, after every setup above: enabled while Obsidian runs, the layout
       is already ready and onLayoutReady calls back at once */
    this.app.workspace.onLayoutReady(() => this.apply());
  }

  // ---- shared: plugin-settings ----
  /* Take in the saved settings (raw: what loadData gave), with what follows
     them: their backups and the commands. First in onload. */
  setUpSettings(raw) {
    this.settings = settingsFrom(raw);
    this.backups = new SettingsBackups(this);
    this.pluginCommands = new PluginCommands(this);
  }

  // Add, refresh or remove the <style> element of every tweak that has CSS
  applyCss() {
    for (const item of ITEMS) {
      if (!item.css) continue;
      let styleEl = this.styleEls.get(item.key);
      if (this.settings[item.key]) {
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.id = STYLE_ID_PREFIX + item.key;
          document.head.appendChild(styleEl);
          this.styleEls.set(item.key, styleEl);
        }
        styleEl.textContent = item.css(this.settings); // rebuilt every time, so slider values apply at once
      } else if (styleEl) {
        styleEl.remove();
        this.styleEls.delete(item.key);
      }
    }
  }

  // Every save goes through here, so the backups see each change of the settings
  async saveData(settings) {
    this.backups.followSave(settings);
    await super.saveData(settings);
  }

  async save() {
    await this.saveData(this.settings);
    if (this.isUnloaded) return; // turned off while the file was written: nothing may be set up again
    this.pluginCommands.follow();
    this.apply();
  }

  /* Put other settings in place of all of them, for a reset, an import or a
     restore (reason: a key of BACKUP_REASONS). The current ones are backed
     up first; when that fails, this throws and nothing has changed. The
     settings object is changed in place, not replaced, so any code that read
     plugin.settings earlier sees the new values. The per-note flags
     (NoteFlags) are not settings: the current ones stay. The errors are
     sentences for the user. */
  async replaceSettings(settings, reason) {
    try {
      await this.backups.add(reason);
    } catch (error) {
      console.error(`${this.manifest.name}: could not back up the settings`, error);
      throw new Error(`nothing was changed, because the current settings could not be backed up (${error.message}).`);
    }
    const current = this.settings;
    const noteState = current[NOTE_STATE_KEY];
    for (const key of Object.keys(current)) delete current[key];
    Object.assign(current, freshDefault(settings));
    if (noteState !== undefined) current[NOTE_STATE_KEY] = noteState;
    await this.save();
    // Obsidian's saveData does not report a failed write (1.16.2 app.js: writeJson), so read it back
    const saved = settingsCopy((await this.loadData()) ?? {});
    if (!isSameValue(saved, settingsCopy(current))) {
      throw new Error("the settings were changed, but could not be saved: a restart brings the old ones back.");
    }
  }
  // ---- end shared: plugin-settings ----

  // Bring every tweak in line with the current settings
  apply() {
    if (this.isUnloaded) return; // the layout can become ready, or a save end, after the plugin was turned off
    this.applyCss();
    this.graph3d.applyTuning();
    this.graph3d.setEnabled(this.settings.graph3d);
    this.graph3d.setRibbonButton(this.graph3d.wantsRibbonButton());
    this.graph2dStarts.setEnabled(this.settings.graph2dSmoothStart);
    this.graphFileTypes.setEnabled(this.settings.graphFileTypes);
  }

  // Listed in the command palette only while a graph with the tweak is open
  addPaletteCommands() {
    this.pluginCommands.add("Turns the colors of the graph's groups on or off, in both graphs.", {
      id: "toggle-color-groups",
      name: "Toggle color groups",
      checkCallback: (checking) => {
        if (!(this.graphFileTypes?.tabs.size > 0)) return false;
        if (!checking) this.graphFileTypes.toggleGroups();
        return true;
      },
    });
  }

  // Stop: undo every tweak
  onunload() {
    this.isUnloaded = true;
    // Gives every open graph its own setData back and removes the section and the button
    this.graphFileTypes?.setEnabled(false);
    // The 3D tabs are left to Obsidian, which rebuilds them after an update (Graph3dViews.release)
    this.graph3d?.release();
    this.graph2dStarts?.setEnabled(false);
    for (const styleEl of this.styleEls.values()) styleEl.remove();
    this.styleEls.clear();
  }
};

/* File types in the graph view (2026-12-26).

   Obsidian's graph shows every attachment as the same dot and can only show
   or hide all of them at once. This tweak adds a "File types" section to the
   graph's own settings panel, after Filters: one row per kind of file with
   an eye (show or hide), a color and the number of files, then a size slider
   for files and a switch for files left without links. A button beside the
   gear opens the panel at that section. It works in the global and the
   local graph; both share the same choices.

   How it works: a graph view keeps a GraphEngine (graphEngineOf), which
   builds the nodes and hands them to view.renderer.setData({ nodes }) on
   every change (1.15.1 app.js). A node is { type, links, color? }, keyed by
   its path; type is "" (note), "attachment", "tag", "unresolved" or
   "focused" (the open file). While on, setData of each open graph's renderer
   is covered by one that passes a filtered copy on, so Obsidian's own
   filters, color groups and saved graph settings stay as they are. A link to
   a node that is not there is skipped by setData itself. A color group's
   color wins over the kind's color, since a group is the narrower choice;
   the "Color groups" switch leaves the groups' colors out, without touching
   the groups, so every dot shows its file type.
   A kind's color is a color value (colorParts), so it can differ in light and
   dark mode; the graph takes only numbers. Each tab works them out in its own
   window and keeps them until the theme, the mode or the choices change
   (GraphFileTypesTab.kindColors). Its strength becomes the `a` of the color:
   the 2D graph draws the dot see-through (GraphNode.render, 1.16.2 app.js),
   the 3D graph mixes it with the background.
   Node size: getSize() of a node is covered the same way, on the nodes of
   files only.

   Highlight from the file list (2026-12-26): while the pointer is on a
   folder in the file explorer, its files stay lit in the graph and the rest
   fades; on a file, that file and what it is linked to. It is the graph's own
   fade: a node or link renders faded when renderer.getHighlightNode() returns
   a node it has no link with (1.15.1 app.js). So while a row is hovered, that
   method is covered to return GRAPH_FADE_NODE, which nothing is linked to,
   and the lit nodes and the links among them get a render() during which it
   returns what it normally would (GraphFileTypesTab.light).
   This fade is slower than the one of a hovered dot (2026-12-26: not
   all of a sudden), in and out, with GRAPH_LIST_FADE_MS in both graphs. In
   the 2D graph each node and link takes only a part of the step Obsidian
   makes per frame (GraphFileTypesTab.renderSlowly).

   The other way round (2026-12-26): while the pointer is on a file's dot,
   the folders it is in get a soft background in the file explorer, the
   nearest one a little stronger. The graph calls renderer.onNodeHover(event,
   path, type) and onNodeUnhover() (1.15.1 app.js); both are covered to tell the
   plugin too. The explorer drops and rebuilds its rows, so one <style> selects
   them by data-path instead of a class on each.

   The name of a hovered dot gets a line around its letters, in the color of
   the background, as the names in the 3D graph have. A node makes its name's
   style in getTextStyle(), again whenever its fontDirty is set (1.16.2
   app.js); on the hovered node that method is covered
   (GraphFileTypesTab.outlineName).

   All of these are internal fields, not public API: if an update renames
   them, no section and no button appear, and the graph works as without the
   plugin. The choices are saved under settings[GRAPH_CHOICES_KEY];
   a missing one means its default, so "Reset all" brings the defaults. */
const GRAPH_CHOICES_KEY = "graphFileTypeChoices";
const GRAPH_VIEW_TYPES = ["graph", "localgraph", "graph-3d", "localgraph-3d"]; // Obsidian's global and local graph (1.15.1 app.js), then our 3D ones
const GRAPH_ICON = "shapes"; // Lucide icon shipped with Obsidian 1.15.1
const GRAPH_SHOWN_ICON = "eye";
const GRAPH_HIDDEN_ICON = "eye-off";
const GRAPH_SIZE_DEFAULT = 100; // %, Obsidian's own size
const GRAPH_SAVE_DELAY_MS = 400; // wait for a color or slider drag to settle before writing data.json
const GRAPH_HOVER_DELAY_MS = 60; // the pointer rests this long on a row first, so crossing the list does not flicker
const GRAPH_LIST_FADE_MS = 120; // the highlight from the file list covers 63% of its way in this time, 95% in three times this
const GRAPH_LIST_FADE_END_MS = 5 * GRAPH_LIST_FADE_MS; // under 1% is left then: the slow fade is over
const GRAPH_EXPLORER_ROWS = '.workspace-leaf-content[data-type="file-explorer"] :is(.nav-folder-title, .nav-file-title)'; // each has its path in data-path
const GRAPH_FOLDER_MARK_PCT = 8; // accent color in the background of a hovered dot's folders
const GRAPH_NEAREST_MARK_PCT = 15; // and of the nearest folder and the file's own row
const GRAPH_FADE_NODE = { id: "\0" }; // stands for "a node nothing is linked to"; no path has this id
const GRAPH_NAME_RIM = 3; // px at the name's font size, the line around a hovered dot's name; half of it lies under the letters
const GRAPH_CLOSED_CLASS = "is-close"; // on the panel while only its buttons show (1.15.1 app.js)
const GRAPH_COLLAPSED_CLASS = "is-collapsed";

/* The kinds of files, in panel order (2026-12-26: a list the user can edit).
   endings: what the path ends in, without the first dot; the longest match
   wins, so with "drawio.svg" in one kind and "svg" in another, fig.drawio.svg
   belongs to the first. color: a color value (colorParts); null = the
   theme's own graph color, named by themeColor (a key of renderer.colors).
   The user's choice, choices.colors[id], goes before it. hidden: hidden
   until shown.
   short: the line in the settings of a type without endings.
   The first and the last three are fixed. The ones between start as
   GRAPH_COMMON_KINDS, the formats Obsidian opens itself; once the user adds,
   edits or removes one, the whole list is saved as choices.kinds. */
const GRAPH_NOTE_KIND = { id: "note", name: "Notes", endings: ["md"], color: null, themeColor: "fill" };
const GRAPH_COMMON_KINDS = [
  { id: "canvas", name: "Canvas", endings: ["canvas"], color: "#e5c07b" },
  { id: "image", name: "Images", endings: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg"], color: "#98c379" },
  { id: "pdf", name: "PDF", endings: ["pdf"], color: "#e06c75" },
  { id: "media", name: "Audio and video", endings: ["mp3", "wav", "m4a", "ogg", "flac", "3gp", "opus", "mp4", "webm", "ogv", "mov", "mkv"], color: "#ff79c6" },
];
const GRAPH_LAST_KINDS = [
  { id: "other", name: "Other files", short: "Files whose ending no type has.", endings: [], color: "#7f848e" },
  {
    id: "tag",
    name: "Tags",
    short: "Shown while Tags is on in the graph's Filters.",
    endings: [],
    color: null,
    themeColor: "fillTag",
  },
  {
    id: "missing",
    name: "Missing notes",
    short: "Notes that are linked to but do not exist.",
    endings: [],
    color: null,
    themeColor: "fillUnresolved",
  },
];
/* The switches of the File types section, drawn in the graph's panel and in
   the plugin's settings (2026-12-26). key: in the choices. The choice is
   saved only as a change from the default, so isInverted marks a switch that
   is on while its choice is missing. tip: the tooltip in the panel, and the
   line in the settings unless there is a shorter one (short). desc: the full
   explanation in the settings, lines as in GROUPS. */
const GRAPH_SWITCHES = [
  {
    key: "ignoreGroups",
    isInverted: true,
    name: "Color groups",
    tip: "Off: the colors of Groups are ignored and every dot shows its file type",
    desc: [
      "On: a dot found by one of the graph's Groups has the color of that group; the others have the color of their type.",
      "",
      "Off: the groups stay saved, but every dot shows its file type.",
      "",
      "Also a command: Toggle color groups, listed while a graph is open.",
    ],
  },
  {
    key: "hideStranded",
    isInverted: false,
    name: "Hide files left without links",
    tip: "Hides what was linked only to hidden kinds",
    desc: [
      "Hides a dot when every dot it was linked to is of a hidden type.",
      "",
      "Not hidden:",
      "The open file, and files that never had a link: those are orphans, and the Orphans switch in the graph's Filters decides about them.",
    ],
  },
  {
    key: "noListHighlight",
    isInverted: true,
    name: "Highlight with file list",
    short: "Links the pointer in the file list with the dots, both ways.",
    tip: "A folder or file under the pointer lights its dots; a dot under the pointer marks its folders",
    desc: [
      "Pointer in the file list:",
      "On a folder, the dots of its files stay lit and the rest fades. On a file, that file and what it is linked to.",
      "",
      "Pointer on a dot:",
      "The folders the file is in are marked in the file list, the nearest one stronger.",
    ],
  },
  {
    key: "ownLines",
    isInverted: true,
    name: "GPU link rendering",
    short: "Draws all links of the 2D graph at once, smoother on a large graph.",
    tip: "2D graph: draws all links in one call on the graphics card, much smoother on a large graph. Not used while Arrows is on. The 3D graph always works this way",
    desc: [
      "On: the graphics card draws all links of the 2D graph in one call. Off: Obsidian draws them one by one.",
      "",
      "Not used:",
      "While Arrows is on in the graph's Display section, since arrows need Obsidian's own links.",
      "",
      "The 3D graph always works this way.",
    ],
  },
];
const GRAPH_SIZE_LIMITS = [25, 200, 5]; // min, max, step of the file size slider, in %
// The texts of that slider, as in GRAPH_SWITCHES
const GRAPH_SIZE_OPTION = {
  name: "File size",
  tip: "Size of the dots of files, compared with notes (100% is Obsidian's own)",
  desc: [
    "Makes the dots of files smaller or larger, from 25% to 200% of the size Obsidian gives them.",
    "",
    "Not changed:",
    "The dots of notes, tags and missing notes.",
  ],
};
const isGraphSwitchOn = ({ key, isInverted }, choices) => (choices[key] === true) !== isInverted;

const GRAPH_NEW_KIND_COLOR = "#61afef";

/* The choices without what the code cannot work with, for a data.json
   changed by hand or an import. A list of kinds that is no list gives way
   to the common ones; a kind needs an id of its own, a name and endings. */
function cleanGraphChoices(raw) {
  if (!isPlainObject(raw)) return {};
  const choices = { ...raw };
  const isText = (value) => typeof value === "string" && value !== "";
  if (Array.isArray(choices.kinds)) {
    const takenIds = new Set([GRAPH_NOTE_KIND, ...GRAPH_LAST_KINDS].map((kind) => kind.id));
    choices.kinds = choices.kinds.filter((kind) => {
      const isUsable = isPlainObject(kind) && isText(kind.id) && isText(kind.name) && Array.isArray(kind.endings);
      if (!isUsable || !kind.endings.every(isText) || takenIds.has(kind.id)) return false;
      takenIds.add(kind.id);
      return true;
    });
  } else {
    delete choices.kinds;
  }
  for (const key of ["hidden", "colors"]) {
    if (key in choices && !isPlainObject(choices[key])) delete choices[key];
  }
  for (const { key } of GRAPH_SWITCHES) {
    if (key in choices && typeof choices[key] !== "boolean") delete choices[key];
  }
  if ("fileSize" in choices) {
    const [min, max] = GRAPH_SIZE_LIMITS;
    if (Number.isFinite(choices.fileSize)) choices.fileSize = Math.max(min, Math.min(max, choices.fileSize));
    else delete choices.fileSize;
  }
  return choices;
}

// The kinds the user can edit, and all of them in panel order
const graphOwnKinds = (choices) => choices.kinds ?? GRAPH_COMMON_KINDS;
const graphKindsOf = (choices) => [GRAPH_NOTE_KIND, ...graphOwnKinds(choices), ...GRAPH_LAST_KINDS];

/* Ending -> kind id, built once per list: graphKindOf runs for every node
   and every edit makes a new list, so the list itself is the key */
const graphEndingMaps = new WeakMap();
function graphEndingsOf(choices) {
  const own = graphOwnKinds(choices);
  let map = graphEndingMaps.get(own);
  if (!map) {
    map = new Map([GRAPH_NOTE_KIND, ...own].flatMap((kind) => kind.endings.map((ending) => [ending, kind.id])));
    graphEndingMaps.set(own, map);
  }
  return map;
}

// "PDF, .dwg  *.dxf" as clean endings: ["pdf", "dwg", "dxf"]
function parseGraphEndings(text) {
  const endings = text.toLowerCase().split(/[\s,;]+/).map((part) => part.replace(/^[*.]+/, ""));
  return [...new Set(endings.filter((ending) => ending && ending !== "md"))];
}

/* The list with a kind added, or changed when its id is already there. An
   ending belongs to one kind: the others lose the ones it takes. */
function withGraphKind(kinds, kind) {
  const taken = new Set(kind.endings);
  const others = kinds.map((other) =>
    other.id === kind.id ? kind : { ...other, endings: other.endings.filter((ending) => !taken.has(ending)) }
  );
  return kinds.some((other) => other.id === kind.id) ? others : [...others, kind];
}

/* The list without a kind. Its endings fall under Other files, except the
   ones a common kind still in the list has by default: they go back to it. */
function withoutGraphKind(kinds, id) {
  const freed = kinds.find((kind) => kind.id === id)?.endings ?? [];
  return kinds
    .filter((kind) => kind.id !== id)
    .map((kind) => {
      const common = GRAPH_COMMON_KINDS.find((other) => other.id === kind.id)?.endings ?? [];
      const back = freed.filter((ending) => common.includes(ending));
      return back.length > 0 ? { ...kind, endings: [...kind.endings, ...back] } : kind;
    });
}

// The kinds that are not files beside the notes: the size slider leaves them alone
const GRAPH_UNSIZED_KINDS = new Set(["note", "tag", "missing"]);

// How much larger or smaller than Obsidian's own size a node is drawn, 1 = the same
function graphSizeFactor(path, type, choices) {
  if (GRAPH_UNSIZED_KINDS.has(graphKindOf(path, type, choices))) return 1;
  return (choices.fileSize ?? GRAPH_SIZE_DEFAULT) / 100;
}

// The kind id of a graph node, from its type and its path
function graphKindOf(path, type, choices) {
  const kindOfEnding = graphEndingsOf(choices);
  if (type === "tag") return "tag";
  if (type === "unresolved") return "missing";
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  // "a.excalidraw.md": look up "excalidraw.md", then "md"
  for (let dot = name.indexOf("."); dot !== -1; dot = name.indexOf(".", dot + 1)) {
    const kind = kindOfEnding.get(name.slice(dot + 1));
    if (kind) return kind;
  }
  return "other";
}

const isGraphKindHidden = (kind, choices) => choices.hidden?.[kind.id] ?? kind.hidden === true;

// The kind's color value, or null for the theme's own; an invalid one, edited by hand, is passed over
const graphKindColor = (kind, choices) =>
  [choices.colors?.[kind.id], kind.color].find((color) => colorParts(color) !== null) ?? null;

const graphKindCss = (kind, choices) => colorCss(graphKindColor(kind, choices));

// The theme's color of a kind (a key of GRAPH3D_COLOR_CLASSES); a file without a color of its own is an attachment
const graphThemeColorOf = (kind) => kind.themeColor ?? "fillAttachment";

/* The choices as entries of a comparison (settingEntries in the
   settings-values block): each reads what the graph would show, so a choice
   equal to its default is no change. */
const graphChoiceEntry = (name, read, textOf) => ({
  name: `File types: ${name}`,
  read: (settings) => read(settings[GRAPH_CHOICES_KEY] ?? {}),
  textOf,
});
const OTHER_SETTINGS = {
  [GRAPH_CHOICES_KEY]: [
    graphChoiceEntry(
      "types",
      (choices) => graphOwnKinds(choices).map(({ id, name, endings }) => ({ id, name, endings })),
      ({ name, endings }) => `${name} (${endings.join(" ")})`
    ),
    graphChoiceEntry(
      "colors",
      (choices) => graphKindsOf(choices).map((kind) => ({ name: kind.name, color: colorParts(graphKindColor(kind, choices)) })),
      ({ name, color }) => `${name}: ${colorText(color)}`
    ),
    graphChoiceEntry(
      "hidden types",
      (choices) => graphKindsOf(choices).filter((kind) => isGraphKindHidden(kind, choices)).map(({ name }) => name),
      (name) => name
    ),
    graphChoiceEntry(GRAPH_SIZE_OPTION.name, (choices) => choices.fileSize ?? GRAPH_SIZE_DEFAULT, (value) => `${value}%`),
    ...GRAPH_SWITCHES.map((option) => graphChoiceEntry(option.name, (choices) => isGraphSwitchOn(option, choices), switchText)),
  ],
};

// A resolved color (resolveCssColor) as the { a, rgb } object the graph's nodes use, and that one as "#rrggbb"
const graphColorOf = ({ hex, alpha }) => ({ a: alpha, rgb: parseInt(hex.slice(1), 16) });
const graphHexOf = (color) => `#${(color?.rgb ?? 0).toString(16).padStart(6, "0")}`;

/* The kinds' colors as the graph's nodes take them: kind id -> { a, rgb }, or
   null for the theme's own. cssOfKinds: kind id -> CSS color or null.
   resolved: CSS color -> { a, rgb }, the ones known already, since each costs
   a style calculation in el; it is brought up to date. */
function resolveKindColors(cssOfKinds, el, resolved) {
  const inUse = new Set(cssOfKinds.values());
  for (const css of [...resolved.keys()]) {
    if (!inUse.has(css)) resolved.delete(css);
  }
  const colorOf = (css) => {
    if (css === null) return null;
    if (!resolved.has(css)) {
      const color = resolveCssColor(el, css);
      resolved.set(css, color === null ? null : graphColorOf(color));
    }
    return resolved.get(css);
  };
  return new Map([...cssOfKinds].map(([id, css]) => [id, colorOf(css)]));
}

/* The theme's own color of a kind as a color value, where the color window
   starts without a choice. Read in both modes, in boxes that are gone again
   before the page is drawn. */
function graphThemeColorValue(themeColor) {
  const hostEl = document.body.createDiv();
  hostEl.style.display = "none";
  const { light, dark } = addModeBoxes(hostEl.createDiv());
  const read = graphColorReader();
  const cssIn = (boxEl) => {
    const color = readGraphThemeColors(boxEl, read)[themeColor];
    const alpha = Math.round(color.a * 255).toString(16).padStart(2, "0");
    return `${graphHexOf(color)}${color.a < 1 ? alpha : ""}`;
  };
  const value = { base: cssIn(light), light: cssIn(light), dark: cssIn(dark) };
  hostEl.remove();
  return value;
}

// How many nodes of the graph data each kind has
function graphKindCounts(nodes, choices) {
  const counts = Object.fromEntries(graphKindsOf(choices).map((kind) => [kind.id, 0]));
  for (const [path, node] of Object.entries(nodes)) counts[graphKindOf(path, node.type, choices)] += 1;
  return counts;
}

// The paths that have a link in or out among the given nodes
function graphLinkedPaths(nodes) {
  const linked = new Set();
  for (const [path, node] of Object.entries(nodes)) {
    for (const target of Object.keys(node.links ?? {})) {
      if (target === path || !Object.hasOwn(nodes, target)) continue;
      linked.add(path);
      linked.add(target);
    }
  }
  return linked;
}

// Whether a node's path is the hovered row's file, or lies in its folder at any depth
const isGraphPathUnder = (nodePath, rowPath) => nodePath === rowPath || nodePath.startsWith(`${rowPath}/`);

// The folders a path is in, outermost first: "a/b/c.md" -> ["a", "a/b"]
function graphFoldersOf(path) {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

// The CSS that marks the folders of a hovered dot, and its own row where it is shown
function graphFolderMarkCss(path) {
  const mark = (selector, rowPath, percent) =>
    `${selector}[data-path="${cssStringContent(rowPath)}"] {
  background-color: color-mix(in srgb, var(--interactive-accent) ${percent}%, transparent);
}`;
  const folders = graphFoldersOf(path);
  return [
    ...folders.map((folder, index) =>
      mark(".nav-folder-title", folder, index === folders.length - 1 ? GRAPH_NEAREST_MARK_PCT : GRAPH_FOLDER_MARK_PCT)
    ),
    mark(".nav-file-title", path, GRAPH_NEAREST_MARK_PCT),
  ].join("\n");
}

/* The graph data with the choices applied, as a copy: the hidden kinds
   left out, the others colored. kindColors: from resolveKindColors. The open
   file always stays, or its local
   graph would lose its center. With hideStranded, a node also goes when
   every node it was linked to is hidden; one that never had a link is an
   orphan, which Obsidian's own Orphans switch decides about. */
function shapeGraphData(data, choices, kindColors) {
  const kinds = new Map(
    graphKindsOf(choices).map((kind) => [kind.id, { hidden: isGraphKindHidden(kind, choices), color: kindColors.get(kind.id) ?? null }])
  );
  const nodes = {};
  for (const [path, node] of Object.entries(data.nodes)) {
    const { hidden, color } = kinds.get(graphKindOf(path, node.type, choices));
    if (hidden && node.type !== "focused") continue;
    // The engine sets a node's color only from a color group
    const groupColor = choices.ignoreGroups ? null : node.color;
    nodes[path] = groupColor || (!node.color && !color) ? node : { ...node, color };
  }
  if (choices.hideStranded) {
    const linkedBefore = graphLinkedPaths(data.nodes);
    const linkedNow = graphLinkedPaths(nodes);
    for (const [path, node] of Object.entries(nodes)) {
      if (node.type !== "focused" && linkedBefore.has(path) && !linkedNow.has(path)) delete nodes[path];
    }
  }
  return { ...data, nodes };
}

/* GPU link rendering in the graph (2026-12-26).

   Obsidian draws the graph with PixiJS on the graphics card, but each link is
   three PixiJS objects that the processor places and hands over one by one in
   every frame (1.15.1 app.js: GraphLink.render). Measured on a graph of 1,672
   nodes and 10,716 links (1.15.1): 38 ms a frame, 13 to 14 ms with all lines
   in one mesh. This class is that mesh: one vertex buffer holds every line, and
   the card draws it in a single call.

   How it takes over: each link gets an initGraphics() and a render() that do
   nothing, so Obsidian makes no objects for it; the first link's render(),
   which runs once per frame after the nodes', fills the buffer instead. The
   look is GraphLink.render's: a line ends at the edge of its nodes, links
   both ways are one line, a hovered node's links take the highlight color,
   the others fade. Arrows are not drawn here: with Obsidian's Arrows switch
   on, its own lines are used. Any error while filling the buffer gives the
   lines back to Obsidian until the graph is opened again. */
const GRAPH_FADED = 0.2; // opacity of a faded line (C3 in the 1.15.1 app.js, y3 in 1.16.2)
const GRAPH_FADE_KEEP = 0.9; // share of the old opacity kept each frame, so a line fades instead of jumping
const GRAPH_LINE_CORNERS = [1, -1, -1, 1]; // the side of the line each of its 4 corners is on
const GRAPH_LINE_VERTEX_FLOATS = 6; // start x, y, end x, y, opacity, highlighted
const GRAPH_LINE_FLOATS = GRAPH_LINE_VERTEX_FLOATS * GRAPH_LINE_CORNERS.length;
const GRAPH_LINE_VERTEX_SHADER = `
precision highp float;
attribute vec2 aHere;
attribute vec2 aThere;
attribute vec2 aLook;
attribute float aSide;
uniform mat3 translationMatrix;
uniform mat3 projectionMatrix;
uniform float halfWidth;
varying vec2 vLook;
void main() {
  // The tiny offset keeps normalize() defined for a line of length 0
  vec2 along = normalize(aThere - aHere + vec2(1e-6));
  vec2 corner = aHere + vec2(-along.y, along.x) * aSide * halfWidth;
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(corner, 1.0)).xy, 0.0, 1.0);
  vLook = aLook;
}`;
const GRAPH_LINE_FRAGMENT_SHADER = `
precision mediump float;
varying vec2 vLook;
uniform vec4 lineColor;
uniform vec4 highlightColor;
void main() {
  vec4 color = vLook.y > 0.5 ? highlightColor : lineColor;
  float alpha = color.a * vLook.x;
  gl_FragColor = vec4(color.rgb * alpha, alpha);
}`;

// Links both ways between two nodes are drawn once, by the one Obsidian picks (GraphLink.render)
const isGraphLinkDrawn = ({ source, target }) =>
  !(Object.hasOwn(source.reverse, target.id) && source.id.localeCompare(target.id) < 0);

/* Write one line's 4 corners into the vertex array at `offset`. The line runs
   from (ax, ay) to (bx, by), shortened by the radius of the node at each end;
   between nodes that touch it gets length 0. */
function writeGraphLine(vertices, offset, ax, ay, bx, by, startRadius, endRadius, opacity, highlighted) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.sqrt(dx * dx + dy * dy);
  const isShown = length > startRadius + endRadius;
  const startX = isShown ? ax + (dx * startRadius) / length : ax;
  const startY = isShown ? ay + (dy * startRadius) / length : ay;
  const endX = isShown ? bx - (dx * endRadius) / length : ax;
  const endY = isShown ? by - (dy * endRadius) / length : ay;
  for (let corner = 0; corner < 4; corner++) {
    const at = offset + corner * GRAPH_LINE_VERTEX_FLOATS;
    // The last two corners sit at the end, looking back: GRAPH_LINE_CORNERS swaps their sides
    const isStart = corner < 2;
    vertices[at] = isStart ? startX : endX;
    vertices[at + 1] = isStart ? startY : endY;
    vertices[at + 2] = isStart ? endX : startX;
    vertices[at + 3] = isStart ? endY : startY;
    vertices[at + 4] = isShown ? opacity : 0;
    vertices[at + 5] = highlighted ? 1 : 0;
  }
}

// { a, rgb } as the four 0-1 numbers a shader takes
const graphShaderColor = ({ a, rgb }) => [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, a];

const doNothing = () => {};

class GraphLineBatch {
  // onFail: called after an error gave the lines back to Obsidian
  constructor(renderer, onFail) {
    this.renderer = renderer;
    this.onFail = onFail;
    this.covered = []; // every link taken over
    this.links = []; // the ones that are drawn
    this.litNodes = null; // nodes lit from the file list, or null
    this.fadePace = 1; // part of the normal fade step made per frame (GraphFileTypesTab.startFrame)
    this.mesh = null;
    this.hasFailed = false;
  }

  get isOn() {
    return this.covered.length > 0;
  }

  /* Whether the renderer has every internal field takeOver() and fill() use.
     A missing one would throw nothing: the numbers become NaN and every line
     vanishes, so it is checked before the lines are taken over. */
  canDraw() {
    const { renderer } = this;
    const link = renderer.links[0];
    const isNumber = (value) => typeof value === "number";
    const isUsableNode = (node) =>
      isNumber(node?.x) &&
      isNumber(node.y) &&
      typeof node.rendered === "boolean" &&
      typeof node.getSize === "function" &&
      typeof node.reverse === "object";
    return (
      typeof window.PIXI?.Mesh === "function" &&
      [renderer.scale, renderer.nodeScale, renderer.fLineSizeMult].every(isNumber) &&
      typeof renderer.fShowArrow === "boolean" &&
      isNumber(renderer.colors?.line?.rgb) &&
      isNumber(renderer.colors.lineHighlight?.rgb) &&
      ["clearGraphics", "initGraphics", "render"].every((name) => typeof link[name] === "function") &&
      isUsableNode(link.source) &&
      isUsableNode(link.target)
    );
  }

  // Take over the graph's current links; called again after every setData
  takeOver() {
    if (this.hasFailed) return;
    const { links } = this.renderer;
    const isSame = links.length === this.covered.length && links.every((link, index) => link === this.covered[index]);
    if (this.isOn && isSame) return; // only colors or sizes changed: the mesh still fits
    this.release();
    if (links.length === 0 || !this.canDraw()) return;
    for (const link of links) {
      link.clearGraphics();
      link.initGraphics = doNothing;
      link.render = doNothing;
    }
    links[0].render = () => this.draw();
    this.covered = [...links];
    this.links = links.filter(isGraphLinkDrawn);
    this.opacities = new Float32Array(this.links.length).fill(-1); // -1: no earlier frame to fade from
    this.vertices = new Float32Array(this.links.length * GRAPH_LINE_FLOATS);
  }

  // Give the lines back: Obsidian makes its own objects again in the next frame
  release() {
    for (const link of this.covered) {
      delete link.initGraphics;
      delete link.render;
    }
    this.covered = [];
    this.links = [];
    this.dropMesh();
  }

  dropMesh() {
    if (this.mesh && !this.mesh.destroyed) {
      this.mesh.parent?.removeChild(this.mesh);
      this.mesh.geometry?.destroy();
      this.mesh.destroy();
    }
    this.mesh = null;
  }

  buildMesh() {
    const { PIXI } = window;
    const count = this.links.length;
    const sides = new Float32Array(count * 4);
    const corners = new Uint32Array(count * 6); // two triangles per line
    for (let index = 0; index < count; index++) {
      const first = index * 4;
      sides.set(GRAPH_LINE_CORNERS, first);
      corners.set([first, first + 1, first + 2, first + 1, first + 3, first + 2], index * 6);
    }
    this.buffer = new PIXI.Buffer(this.vertices, false, false);
    const stride = GRAPH_LINE_VERTEX_FLOATS * 4; // bytes
    const geometry = new PIXI.Geometry()
      .addAttribute("aHere", this.buffer, 2, false, PIXI.TYPES.FLOAT, stride, 0)
      .addAttribute("aThere", this.buffer, 2, false, PIXI.TYPES.FLOAT, stride, 8)
      .addAttribute("aLook", this.buffer, 2, false, PIXI.TYPES.FLOAT, stride, 16)
      .addAttribute("aSide", new PIXI.Buffer(sides, true, false), 1)
      .addIndex(new PIXI.Buffer(corners, true, true));
    const uniforms = { halfWidth: 1, lineColor: [0, 0, 0, 0], highlightColor: [0, 0, 0, 0] };
    this.mesh = new PIXI.Mesh(geometry, PIXI.Shader.from(GRAPH_LINE_VERTEX_SHADER, GRAPH_LINE_FRAGMENT_SHADER, uniforms));
    this.mesh.eventMode = "none"; // the pointer goes through to the nodes
    // First child, like the links' own zIndex 0: under every node
    this.renderer.hanger.addChildAt(this.mesh, 0);
  }

  // Once per frame, from the first link's render()
  draw() {
    try {
      // The drawing area is made again when the tab moves to another window
      if (!this.mesh || this.mesh.destroyed || this.mesh.parent !== this.renderer.hanger) {
        this.dropMesh();
        this.buildMesh();
      }
      this.fill();
    } catch (error) {
      console.error("GPU link rendering failed, back to Obsidian's own", error);
      this.hasFailed = true;
      this.release();
      this.onFail();
      this.renderer.changed();
    }
  }

  fill() {
    const { renderer, links, opacities, vertices, litNodes } = this;
    // The class's own method: past the cover GraphFileTypesTab.light puts on it
    const hovered = Object.getPrototypeOf(renderer).getHighlightNode.call(renderer);
    const radii = new Map(); // node -> its radius, worked out once per frame, not once per link
    for (const node of renderer.nodes) radii.set(node, node.getSize() * renderer.nodeScale);
    const fadeStep = (1 - GRAPH_FADE_KEEP) * this.fadePace;
    for (let index = 0; index < links.length; index++) {
      const { source, target } = links[index];
      const isHovered = hovered !== null && hovered !== undefined && (source === hovered || target === hovered);
      let isFull = true;
      if (hovered) isFull = isHovered;
      else if (litNodes) isFull = litNodes.has(source) && litNodes.has(target);
      const aim = isFull ? 1 : GRAPH_FADED;
      const before = opacities[index];
      opacities[index] = before < 0 ? aim : before + (aim - before) * fadeStep;
      // A node appears a few frames after it is added; its lines wait for it
      const opacity = source.rendered && target.rendered ? opacities[index] : 0;
      writeGraphLine(
        vertices, index * GRAPH_LINE_FLOATS,
        source.x, source.y, target.x, target.y,
        radii.get(source), radii.get(target), opacity, isHovered
      );
    }
    this.buffer.update(vertices);
    const { uniforms } = this.mesh.shader;
    uniforms.halfWidth = renderer.fLineSizeMult / renderer.scale / 2;
    uniforms.lineColor = graphShaderColor(renderer.colors.line);
    uniforms.highlightColor = graphShaderColor(renderer.colors.lineHighlight);
  }
}

// The view's GraphEngine: the global graph calls it dataEngine, the local one engine (1.15.1 app.js)
const graphEngineOf = (view) => view?.dataEngine ?? view?.engine;

/* While a graph's tab opens, its engine renders about five times in one go
   (its options, its search and the view each ask for it, 1.16.2 app.js), and
   the page stood still for 150 to 225 ms on 1,687 dots. All of them become
   one, in a task of its own, so the tab shows first. */
function renderOnceAtStart(engine, renderer) {
  const { render } = engine;
  let isAsked = false;
  let isOver = false;
  const renderSoon = (...args) => {
    if (isOver) return render.apply(engine, args); // for whoever still holds this function
    if (!isAsked) window.setTimeout(renderNow, 0);
    isAsked = true;
    return undefined;
  };
  const renderNow = () => {
    isOver = true;
    if (engine.render === renderSoon) delete engine.render; // from now on the class's own
    if (!renderer.destroyed) engine.render();
  };
  engine.render = renderSoon;
}

/* The first solid background from an element outwards, as a number: what a
   graph drawn in it stands on. read: a graphColorReader(). */
function graphBackgroundOf(containerEl, read) {
  const win = windowOf(containerEl);
  for (let el = containerEl; el; el = el.parentElement) {
    const { a, rgb } = read(win.getComputedStyle(el).backgroundColor, 1);
    if (a > 0.99) return rgb;
  }
  return win.document.body.classList.contains("theme-dark") ? 0x1e1e1e : 0xffffff;
}

// One open graph tab: its covered setData, its button and its panel section
class GraphFileTypesTab {
  constructor(owner, view) {
    this.owner = owner;
    this.renderer = view.renderer;
    this.engine = graphEngineOf(view);
    this.controlsEl = this.engine.controlsEl;
    this.data = null; // what the engine last sent, before the choices
    this.rows = new Map(); // kind id -> its row's elements
    this.resolved = new Map(); // CSS color -> { a, rgb }, for the kinds' colors in this window
    this.resolvedIn = null; // the <body> they were worked out in
    this.litPath = null; // the file explorer row whose files are lit, or null
    this.coveredItems = []; // the nodes and links whose render() is covered, while lit or fading
    this.isDrawingLit = false; // true while a lit one of them renders
    this.fadeEnds = 0; // performance.now() when the slow fade is over
    this.lastFrame = 0; // performance.now() of its last frame, or 0
    this.outlinedNode = null; // the 2D graph's hovered node, whose name has the line around it
    // If the batch fails while a folder is lit, its lines need the covers of light()
    this.batch = new GraphLineBatch(this.renderer, () => this.light(this.litPath));
    this.addButton();
    this.addSection();
    this.setData = (data) => {
      this.data = data;
      this.redraw();
    };
    this.renderer.setData = this.setData; // covers the class's own method on this renderer only
    // Obsidian's Arrows switch arrives here: arrows need its own lines
    this.setRenderOptions = (options) => {
      Object.getPrototypeOf(this.renderer).setRenderOptions.call(this.renderer, options);
      if (this.batch.isOn === this.wantsBatch) return;
      this.updateBatch();
      this.light(this.litPath);
    };
    this.renderer.setRenderOptions = this.setRenderOptions;
    this.coverNodeHover();
  }

  /* Act on the hovered dot, besides what the engine does with it (its own two
     functions): mark its folders, outline its name. */
  coverNodeHover() {
    const { renderer, owner } = this;
    this.engineHover = { onNodeHover: renderer.onNodeHover, onNodeUnhover: renderer.onNodeUnhover };
    renderer.onNodeHover = (event, path, type) => {
      owner.markFolders(type === "tag" || type === "unresolved" ? null : path);
      this.outlineName(renderer.nodeLookup?.[path] ?? null);
      this.engineHover.onNodeHover?.(event, path, type);
    };
    renderer.onNodeUnhover = () => {
      owner.markFolders(null);
      this.outlineName(null);
      this.engineHover.onNodeUnhover?.();
    };
  }

  // Put the line around one node's name and take it off the one before; null: only take it off
  outlineName(node) {
    if (node === this.outlinedNode) return;
    if (this.outlinedNode) {
      delete this.outlinedNode.getTextStyle;
      this.outlinedNode.fontDirty = true; // its next render() makes the style again
    }
    this.outlinedNode = null;
    // The 3D graph draws its names itself, with their line
    if (!node || this.renderer.isGraph3d || typeof node.getTextStyle !== "function") return;
    const ownStyle = Object.getPrototypeOf(node).getTextStyle;
    node.getTextStyle = () => {
      const background = graphBackgroundOf(this.controlsEl.parentElement, graphColorReader());
      return Object.assign(ownStyle.call(node), { stroke: background, strokeThickness: GRAPH_NAME_RIM, lineJoin: "round" });
    };
    node.fontDirty = true;
    this.outlinedNode = node;
  }

  // Whether a view has every internal field this class uses
  static fits(view) {
    return (
      typeof view?.renderer?.setData === "function" &&
      typeof view.renderer.getHighlightNode === "function" &&
      Array.isArray(view.renderer.nodes) &&
      Array.isArray(view.renderer.links) &&
      typeof view.renderer.setRenderOptions === "function" &&
      typeof graphEngineOf(view)?.render === "function" &&
      typeof graphEngineOf(view).controlsEl?.querySelector === "function"
    );
  }

  /* Undo everything. A graph that is still open is drawn again by its
     engine, without the choices; a closed one is left alone. */
  detach(isOpen) {
    this.light(null);
    this.uncoverRenders(); // without waiting for the fade
    this.owner.markFolders(null);
    this.outlineName(null);
    Object.assign(this.renderer, this.engineHover);
    this.batch.release();
    this.buttonEl.remove();
    this.sectionEl.remove();
    if (this.renderer.setData === this.setData) delete this.renderer.setData;
    if (this.renderer.setRenderOptions === this.setRenderOptions) delete this.renderer.setRenderOptions;
    if (!isOpen) return;
    for (const node of this.renderer.nodes) delete node.getSize;
    this.engine.render();
  }

  // Send the last data to the graph again with the current choices
  redraw() {
    if (!this.data?.nodes || this.renderer.destroyed) return;
    const { choices } = this.owner;
    const shaped = shapeGraphData(this.data, choices, this.kindColors());
    // The class's method, reached past the cover this object put over it
    Object.getPrototypeOf(this.renderer).setData.call(this.renderer, shaped);
    this.resizeNodes();
    this.updateRows();
    this.updateBatch(); // the links may be new ones
    if (this.litPath !== null) this.light(this.litPath); // and the nodes
  }

  // The kinds' colors in the window this tab is in now; a popout window has a document of its own
  kindColors() {
    const { body } = this.controlsEl.doc;
    if (this.resolvedIn !== body) this.forgetColors();
    this.resolvedIn = body;
    return resolveKindColors(this.owner.cssOfKinds(), body, this.resolved);
  }

  // The theme or its mode changed: the next redraw works the colors out again
  forgetColors() {
    this.resolved.clear();
  }

  get wantsBatch() {
    // The 3D renderer draws its own lines
    return !this.renderer.isGraph3d && !this.owner.choices.ownLines && !this.renderer.fShowArrow && !this.batch.hasFailed;
  }

  updateBatch() {
    // Covers of links go first: the batch puts its own on the same links
    this.uncoverRenders();
    if (this.wantsBatch) this.batch.takeOver();
    else this.batch.release();
    this.renderer.changed?.();
  }

  // Whether this graph is on screen, not in a tab behind another one
  get isVisible() {
    return this.controlsEl.offsetParent !== null;
  }

  /* Light the files under a file explorer path and fade the rest; null ends
     it. A path with no file in the graph fades nothing. */
  light(path) {
    const { renderer } = this;
    if (this.litPath === null && path === null) return;
    this.uncoverRenders();
    this.litPath = path;
    const litNodes = path === null ? null : this.nodesUnder(path);
    if (renderer.isGraph3d) {
      renderer.setLitNodes(litNodes);
      return;
    }
    this.batch.litNodes = litNodes; // the batch fades its lines itself
    this.fadeEnds = performance.now() + GRAPH_LIST_FADE_END_MS;
    this.lastFrame = 0;
    this.coverRenders(litNodes);
    renderer.changed?.();
  }

  // The nodes a file explorer path lights, or null when none is in the graph
  nodesUnder(path) {
    const { nodes, nodeLookup } = this.renderer;
    const lit = new Set(nodes.filter((node) => isGraphPathUnder(node.id, path)));
    // A single file: its neighbours too, as when its dot is hovered
    const file = nodeLookup?.[path];
    const neighbours = file ? file.getRelated().map((id) => nodeLookup[id]) : [];
    for (const node of neighbours.filter(Boolean)) lit.add(node);
    return lit.size > 0 ? lit : null;
  }

  /* Cover the render() of every node, and of every link the batch does not
     draw. litNodes: null while the highlight only fades out. */
  coverRenders(litNodes) {
    const { renderer } = this;
    if (litNodes) {
      const ownHighlight = Object.getPrototypeOf(renderer).getHighlightNode;
      // A dot hovered in the graph itself still goes first
      renderer.getHighlightNode = () => ownHighlight.call(renderer) ?? (this.isDrawingLit ? null : GRAPH_FADE_NODE);
    }
    this.coveredItems = [...renderer.nodes, ...(this.batch.isOn ? [] : renderer.links)];
    this.coveredItems.forEach((item, index) => {
      const ownRender = Object.getPrototypeOf(item).render;
      const ends = item.source ? [item.source, item.target] : [item];
      const isLit = litNodes !== null && ends.every((node) => litNodes.has(node));
      item.render = () => {
        if (index === 0) this.startFrame(litNodes !== null);
        this.isDrawingLit = isLit;
        try {
          this.renderSlowly(item, ownRender);
        } finally {
          this.isDrawingLit = false;
        }
      };
    });
  }

  uncoverRenders() {
    for (const item of this.coveredItems) delete item.render;
    this.coveredItems = [];
    this.batch.fadePace = 1;
    delete this.renderer.getHighlightNode;
  }

  /* Once per frame, from the first covered node, before the others and the
     batch: how much of Obsidian's own fade step this frame makes. */
  startFrame(isLit) {
    const { renderer, batch } = this;
    const now = performance.now();
    batch.fadePace = 1;
    if (now >= this.fadeEnds) {
      if (!isLit) this.uncoverRenders();
      return;
    }
    // The first frame, or one after a stop, counts as a normal one
    const ms = this.lastFrame === 0 ? 16 : Math.max(1, Math.min(50, now - this.lastFrame));
    this.lastFrame = now;
    renderer.changed?.(); // Obsidian stops drawing after 60 frames without a change
    // A dot hovered in the graph itself keeps Obsidian's pace
    if (Object.getPrototypeOf(renderer).getHighlightNode.call(renderer)) return;
    batch.fadePace = Math.min(1, glideShare(ms, GRAPH_LIST_FADE_MS) / (1 - GRAPH_FADE_KEEP));
  }

  /* Render a node or link, then take back a part of the fade step it made.
     A node keeps its opacity in fadeAlpha and multiplies it into its circle
     and name; a link keeps it in its line and arrow (1.16.2 app.js). */
  renderSlowly(item, ownRender) {
    const pace = this.batch.fadePace;
    const { fadeAlpha, line, arrow } = item;
    const lineAlpha = line?.alpha;
    const arrowAlpha = arrow?.alpha;
    ownRender.call(item);
    if (pace === 1 || !item.rendered) return;
    const slowed = (before, after) => before + (after - before) * pace;
    if (line) line.alpha = slowed(lineAlpha, line.alpha);
    if (arrow) arrow.alpha = slowed(arrowAlpha, arrow.alpha);
    if (!(item.fadeAlpha > 0)) return; // a link, or nothing to scale
    const opacity = slowed(fadeAlpha, item.fadeAlpha);
    const ratio = opacity / item.fadeAlpha;
    item.fadeAlpha = opacity;
    if (item.circle) item.circle.alpha *= ratio;
    if (item.text) item.text.alpha *= ratio;
  }

  resizeNodes() {
    let changed = false;
    for (const node of this.renderer.nodes) {
      const own = Object.hasOwn(node, "getSize");
      const factor = graphSizeFactor(node.id, node.type, this.owner.choices);
      const isSized = factor !== 1;
      if (!isSized && !own) continue;
      const classSize = Object.getPrototypeOf(node).getSize;
      if (isSized) node.getSize = () => classSize.call(node) * factor;
      else delete node.getSize;
      changed = true;
    }
    if (!changed) return;
    // The 3D renderer keeps the sizes on the graphics card and must read them again
    if (this.renderer.restyle) this.renderer.restyle();
    else this.renderer.changed?.();
  }

  // Under Obsidian's own buttons, before the panel's sections
  addButton() {
    this.buttonEl = createDiv({ cls: "clickable-icon graph-controls-button graph-3d-button" });
    setIcon(this.buttonEl, GRAPH_ICON);
    setTooltip(this.buttonEl, "File types", { placement: "left" });
    this.buttonEl.addEventListener("click", () => {
      this.controlsEl.classList.remove(GRAPH_CLOSED_CLASS);
      this.setCollapsed(false);
      // "nearest" scrolls only when the section does not fit, so the panel's X stays in view
      this.sectionEl.scrollIntoView({ block: "nearest" });
    });
    this.controlsEl.insertBefore(this.buttonEl, this.controlsEl.querySelector(".graph-control-section"));
  }

  // The section, built with the classes of Obsidian's own so it looks the same
  addSection() {
    this.sectionEl = createDiv({ cls: "tree-item graph-control-section graph-3d-section" });
    const headerEl = this.sectionEl.createDiv({ cls: "tree-item-self mod-collapsible" });
    this.arrowEl = headerEl.createDiv({ cls: "tree-item-icon collapse-icon" });
    setIcon(this.arrowEl, "right-triangle");
    headerEl.createDiv({ cls: "tree-item-inner" }).createEl("header", { cls: "graph-control-section-header", text: "File types" });
    headerEl.addEventListener("click", () => this.setCollapsed(!this.sectionEl.classList.contains(GRAPH_COLLAPSED_CLASS)));

    const bodyEl = this.sectionEl.createDiv({ cls: "tree-item-children" });
    this.rowsEl = bodyEl.createDiv();
    this.addRows();
    this.addNewKindButton(bodyEl);
    this.addOptions(bodyEl);

    /* Not first: Obsidian's "Restore default settings" icon sits beside the
       first section's title and resets the whole panel, color groups too */
    const filtersEl = this.controlsEl.querySelector(".graph-control-section.mod-filter");
    if (filtersEl) filtersEl.after(this.sectionEl);
    else this.controlsEl.append(this.sectionEl);
  }

  setCollapsed(collapsed) {
    this.sectionEl.classList.toggle(GRAPH_COLLAPSED_CLASS, collapsed);
    this.arrowEl.classList.toggle(GRAPH_COLLAPSED_CLASS, collapsed);
  }

  // The rows, made again whenever the list of kinds is another one
  addRows() {
    this.rowsEl.empty();
    this.rows.clear();
    this.shownKinds = graphOwnKinds(this.owner.choices);
    for (const kind of graphKindsOf(this.owner.choices)) this.addRow(this.rowsEl, kind);
  }

  addNewKindButton(parentEl) {
    const buttonsEl = parentEl.createDiv({ cls: "graph-3d-buttons" });
    buttonsEl.createEl("button", { text: "Add file type" }).addEventListener("click", () => this.owner.editKind(null));
  }

  // One kind: eye, color, name, edit (not on the fixed kinds), reset (only while its color is changed), count
  addRow(parentEl, kind) {
    const rowEl = parentEl.createDiv({ cls: "graph-3d-row" });
    const eyeEl = rowEl.createDiv({ cls: "clickable-icon" });
    eyeEl.addEventListener("click", () => this.owner.toggleKind(kind));
    const colorEl = rowEl.createEl("button", { cls: "graph-3d-color", attr: { "aria-label": `Color of ${kind.name}` } });
    colorEl.addEventListener("click", () => this.owner.pickColor(kind));
    const nameEl = rowEl.createSpan({ cls: "graph-3d-name", text: kind.name });
    if (kind.endings.length > 0) setTooltip(nameEl, kind.endings.map((ending) => `.${ending}`).join(" "));
    const countEl = rowEl.createSpan({ cls: "graph-3d-count" });
    const actionsEl = rowEl.createDiv({ cls: "graph-3d-actions" });
    const isEditable = this.shownKinds.includes(kind);
    if (isEditable) {
      const editEl = actionsEl.createDiv({ cls: "clickable-icon", attr: { "aria-label": `Edit or remove ${kind.name}` } });
      setIcon(editEl, "pencil");
      editEl.addEventListener("click", () => this.owner.editKind(kind));
    }
    const resetEl = actionsEl.createDiv({ cls: "clickable-icon", attr: { "aria-label": "Default color" } });
    setIcon(resetEl, "rotate-ccw");
    resetEl.addEventListener("click", () => this.owner.setColor(kind, null));
    this.rows.set(kind.id, { rowEl, eyeEl, colorEl, resetEl, countEl, isEditable });
  }

  // Under the rows: size of files, the switches, three shortcuts
  addOptions(parentEl) {
    new Setting(parentEl)
      .setName(GRAPH_SIZE_OPTION.name)
      .setTooltip(GRAPH_SIZE_OPTION.tip)
      .setClass("mod-slider")
      .addSlider((slider) => {
        this.sizeSlider = slider;
        slider.setLimits(...GRAPH_SIZE_LIMITS).setValue(GRAPH_SIZE_DEFAULT).setDynamicTooltip();
        slider.sliderEl.addEventListener("input", () => this.owner.change({ fileSize: Number(slider.sliderEl.value) }));
      });
    this.switches = GRAPH_SWITCHES.map((option) => {
      const setting = new Setting(parentEl).setName(option.name).setTooltip(option.tip).setClass("mod-toggle");
      let control = null;
      setting.addToggle((toggle) => {
        control = toggle;
        toggle.setValue(isGraphSwitchOn(option, this.owner.choices)).onChange((isOn) => this.owner.setSwitch(option, isOn));
      });
      return { option, control };
    });
    const buttonsEl = parentEl.createDiv({ cls: "graph-3d-buttons" });
    buttonsEl.createEl("button", { text: "Only notes" }).addEventListener("click", () => this.owner.showOnly(["note"]));
    buttonsEl.createEl("button", { text: "Show all" }).addEventListener("click", () => this.owner.showAll());
    buttonsEl.createEl("button", { text: "Reset" }).addEventListener("click", () => this.owner.reset());
  }

  // Bring the section in line with the choices and the graph's current content
  updateRows() {
    const { choices } = this.owner;
    if (this.shownKinds !== graphOwnKinds(choices)) this.addRows();
    const counts = graphKindCounts(this.data.nodes, choices);
    const cssOfKinds = this.owner.cssOfKinds();
    for (const kind of graphKindsOf(choices)) {
      const row = this.rows.get(kind.id);
      const hidden = isGraphKindHidden(kind, choices);
      row.eyeEl.empty();
      setIcon(row.eyeEl, hidden ? GRAPH_HIDDEN_ICON : GRAPH_SHOWN_ICON);
      row.eyeEl.setAttribute("aria-label", hidden ? `Show ${kind.name}` : `Hide ${kind.name}`);
      row.colorEl.style.background = cssOfKinds.get(kind.id) ?? graphHexOf(this.renderer.colors?.[graphThemeColorOf(kind)]);
      const hasOwnColor = Boolean(choices.colors?.[kind.id]);
      row.resetEl.style.display = hasOwnColor ? "" : "none";
      row.rowEl.classList.toggle("has-actions", row.isEditable || hasOwnColor);
      row.countEl.setText(String(counts[kind.id]));
      row.rowEl.classList.toggle("is-off", hidden || counts[kind.id] === 0);
    }
    const size = choices.fileSize ?? GRAPH_SIZE_DEFAULT;
    if (this.sizeSlider.getValue() !== size) this.sizeSlider.setValue(size);
    // setValue calls onChange, which would save again: only when it differs
    for (const { option, control } of this.switches) {
      const isOn = isGraphSwitchOn(option, choices);
      if (control.getValue() !== isOn) control.setValue(isOn);
    }
  }
}

/* The window that adds a file kind, or edits or removes an existing one. Its
   preview shows the kind's dot, and under it a file for each ending. Nothing
   reaches the choices before Save. */
class GraphKindModal extends Modal {
  // kind: null for a new one; actions: { onSave(kind), onRemove() }
  constructor(app, kind, actions) {
    super(app);
    this.kind = kind;
    this.actions = actions;
    this.draft = { name: kind?.name ?? "", endings: kind?.endings.join(", ") ?? "" };
  }

  onOpen() {
    const { contentEl, draft } = this;
    this.titleEl.setText(this.kind ? `Edit ${this.kind.name}` : "Add a file type");
    const { previewEl, settingsEl } = layOutPreviewDialog(this);
    this.modeBoxes = addModeBoxes(previewEl);
    const setDraft = (key, value) => {
      draft[key] = value;
      this.drawPreview();
    };
    new SettingGroup(settingsEl)
      .setHeading("File type")
      .addSetting((row) =>
        row
          .setName("Name")
          .addText((text) => text.setPlaceholder("Spreadsheets").setValue(draft.name).onChange((value) => setDraft("name", value)))
      )
      .addSetting((row) =>
        row
          .setName("File endings")
          .setDesc("Separated by commas. An ending another type has moves to this one.")
          .addText((text) => text.setPlaceholder("xlsx, csv").setValue(draft.endings).onChange((value) => setDraft("endings", value)))
      );
    this.colorSettings = new ColorSettings(settingsEl, {
      value: this.kind?.color ?? GRAPH_NEW_KIND_COLOR,
      modeBoxes: this.modeBoxes,
      onChange: () => this.drawPreview(),
      onValidity: (isValid) => blockSave(!isValid),
    });
    this.drawPreview();
    contentEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) this.save();
    });

    const remove = () => {
      this.actions.onRemove();
      this.close();
    };
    const { blockSave } = addDialogButtons(this, { removeText: "Remove", onRemove: this.kind ? remove : null, onSave: () => this.save() });
  }

  drawPreview() {
    const name = this.draft.name.trim() || "Untitled type";
    const endings = parseGraphEndings(this.draft.endings);
    for (const boxEl of [this.modeBoxes.light, this.modeBoxes.dark]) {
      boxEl.empty();
      addKindSample(boxEl, { name, endings, color: this.colorSettings.css });
    }
  }

  save() {
    if (!this.colorSettings.isValid) return this.colorSettings.focusInvalid(); // the field says why
    const name = this.draft.name.trim();
    const endings = parseGraphEndings(this.draft.endings);
    if (!name || endings.length === 0) {
      new Notice("A file type needs a name and at least one ending (md always belongs to Notes).");
      return;
    }
    const id = this.kind?.id ?? `own-${Date.now().toString(36)}`;
    this.actions.onSave({ id, name, endings, color: this.colorSettings.value });
    this.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}

const GRAPH2D_STEPS = 30; // of the layout before the graph shows: about half a second, and most of the way
const GRAPH2D_WAIT_MAX_MS = 1000; // it shows then, however far it is
const GRAPH2D_CHECK_MS = 16;
const GRAPH2D_DRAW_MS = 6; // of each check: making pictures of dots
const GRAPH2D_DEFAULT_ZOOM = 1; // a graph's zoom when nothing was saved for it (1.16.2 app.js)
const GRAPH2D_FIT_ROOM = 1.1; // times the radius of the graph, for a margin around it

/* The start of one of Obsidian's own graphs (2026-12-30: "the dots
   appear all together, it freezes for a sec and then they spread out").

   Its renderer (1.16.2 app.js) puts new dots at random places in a small
   disc and draws them there, 50 more in each frame, while its layout worker
   (sim.js) starts up; it also glides from zoom 1 to the saved zoom. Here all
   that goes on as ever, but unseen: the picture is transparent, by a class
   on its element, until the worker has made GRAPH2D_STEPS steps and every
   dot has its picture. Nothing of Obsidian's is replaced. The zoom is set to
   its goal, the pictures are asked for earlier by the renderer's own
   methods, and the worker's messages are only listened to.

   The renderer's fields are internal: fits() checks them, and without them
   the graph starts the ordinary way. */
class Graph2dStart {
  // isLocal: a local graph, whose zoom is its tab's own
  constructor(renderer, isLocal) {
    this.renderer = renderer;
    this.isLocal = isLocal;
    this.pictureEl = renderer.iframeEl;
    this.stepCount = 0;
    this.isDone = false;
    this.startTime = performance.now();
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    renderer.worker.addEventListener("message", ({ data }) => (this.stepCount += data?.ignore ? 0 : 1), { signal });
    // The view is the user's from the first touch
    for (const name of ["pointerdown", "wheel"]) {
      renderer.containerEl.addEventListener(name, () => this.finish(), { signal, capture: true, passive: true });
    }
    windowOf(renderer.containerEl).addEventListener("keydown", () => this.finish(), { signal, capture: true });
    this.timer = window.setInterval(() => this.check(), GRAPH2D_CHECK_MS);
    this.pictureEl.classList.add(GRAPH2D_START_CLASS, GRAPH2D_WAITING_CLASS);
  }

  // Whether a view is one of Obsidian's graphs that has shown nothing yet, with every internal field used here
  static fits(view) {
    const renderer = view?.renderer;
    return (
      renderer?.isGraph3d !== true &&
      renderer?.destroyed !== true &&
      typeof renderer?.iframeEl?.classList?.add === "function" && // missing on iOS, where the graph has no frame of its own
      typeof renderer.containerEl?.addEventListener === "function" &&
      typeof renderer.worker?.addEventListener === "function" &&
      typeof renderer.setScale === "function" &&
      typeof renderer.changed === "function" &&
      Number.isFinite(renderer.targetScale) &&
      Array.isArray(renderer.nodes) &&
      !renderer.nodes.some((node) => node.rendered)
    );
  }

  check() {
    const { renderer } = this;
    if (renderer.destroyed) {
      this.finish();
      return;
    }
    try {
      renderer.changed(); // it stops drawing when nothing moves
      const isDrawn = this.drawDots();
      const isLate = performance.now() - this.startTime >= GRAPH2D_WAIT_MAX_MS;
      if (!isLate && (!isDrawn || this.stepCount < GRAPH2D_STEPS)) return;
      if (this.isLocal && renderer.targetScale === GRAPH2D_DEFAULT_ZOOM) this.fitView();
      renderer.setScale(renderer.targetScale); // there at once, instead of gliding
    } catch (error) {
      console.error("2D graph: the smooth start stopped", error);
    }
    this.finish();
  }

  // Give some dots their picture, as the renderer does in its frames; true once all have one
  drawDots() {
    const { nodes, px } = this.renderer;
    if (!px || nodes.length === 0) return false;
    const end = performance.now() + GRAPH2D_DRAW_MS;
    for (const node of nodes) {
      if (node.rendered) continue;
      if (typeof node.initGraphics !== "function" || performance.now() > end) return false;
      node.initGraphics();
    }
    return true;
  }

  // Zoom out until every dot is in view; the layout has its middle in the middle of the tab
  fitView() {
    const { renderer } = this;
    const reach = Math.max(...renderer.nodes.map(({ x, y }) => Math.hypot(x, y))) * GRAPH2D_FIT_ROOM;
    const half = (Math.min(renderer.width, renderer.height) / 2) * windowOf(renderer.containerEl).devicePixelRatio;
    if (reach > half && half > 0) renderer.targetScale = half / reach;
  }

  // Show the graph and let go of it, also half-way
  finish() {
    if (this.isDone) return;
    this.isDone = true;
    window.clearInterval(this.timer);
    this.listeners.abort();
    this.pictureEl.classList.remove(GRAPH2D_WAITING_CLASS);
  }
}

/* The tweak: gives each graph a Graph2dStart as it is made. The workspace's
   "layout-change" comes a frame too late, with the first dots drawn already.
   So the functions that make the two views (app.viewRegistry.viewByType,
   internal, 1.16.2 app.js) are covered by ones that call them and then look
   at the new view; turned off, Obsidian's own are back in their place. */
class Graph2dStarts {
  constructor(plugin) {
    this.plugin = plugin;
    this.layoutRef = null; // the workspace "layout-change" listener while on
    this.covers = new Map(); // view type -> { own, cover }: Obsidian's function and ours
    this.starts = new Map(); // graph view -> its Graph2dStart
  }

  get creators() {
    return this.plugin.app.viewRegistry?.viewByType ?? {};
  }

  setEnabled(isOn) {
    if (isOn === (this.layoutRef !== null)) return;
    const { workspace } = this.plugin.app;
    if (isOn) {
      this.layoutRef = workspace.on("layout-change", () => {
        this.forgetClosed();
        this.coverCreators(); // the core plugin may have been turned off and on
      });
      this.coverCreators();
      return;
    }
    workspace.offref(this.layoutRef);
    this.layoutRef = null;
    for (const [type, { own, cover }] of this.covers) {
      if (this.creators[type] === cover) this.creators[type] = own;
    }
    this.covers.clear();
    for (const start of this.starts.values()) this.release(start);
    this.starts.clear();
  }

  coverCreators() {
    for (const type of ["graph", "localgraph"]) {
      const own = this.creators[type];
      if (typeof own !== "function" || own === this.covers.get(type)?.cover) continue;
      const cover = (leaf) => {
        const view = own(leaf);
        this.follow(view, type === "localgraph");
        return view;
      };
      this.covers.set(type, { own, cover });
      this.creators[type] = cover;
    }
  }

  follow(view, isLocal) {
    // Another plugin may still hold our function after the tweak was turned off
    if (this.layoutRef === null || !Graph2dStart.fits(view)) return;
    try {
      this.starts.set(view, new Graph2dStart(view.renderer, isLocal));
      const engine = graphEngineOf(view);
      if (typeof engine?.render === "function") renderOnceAtStart(engine, view.renderer);
    } catch (error) {
      console.error("2D graph: no smooth start", error);
    }
  }

  release(start) {
    start.finish();
    start.pictureEl.classList.remove(GRAPH2D_START_CLASS);
  }

  forgetClosed() {
    for (const [view, start] of [...this.starts]) {
      if (!view.renderer?.destroyed) continue;
      this.release(start);
      this.starts.delete(view);
    }
  }
}

// The tweak: finds the open graphs, holds the choices and saves them
class GraphFileTypes {
  constructor(plugin) {
    this.plugin = plugin;
    this.tabs = new Map(); // graph view -> its GraphFileTypesTab
    this.layoutRef = null; // the workspace "layout-change" listener while on
    this.pointer = null; // AbortController of the document's pointer listeners while on
    this.hoverTimer = null; // pending light() of the row under the pointer
    this.hoveredPath = null; // that row's path, or null
    this.markStyleEl = null; // the <style> marking the folders of a hovered dot
    this.lastChoices = ""; // the choices the graphs were last drawn with, as text
    this.themeRef = null; // the workspace "css-change" listener while on
    this.themeValues = new Map(); // theme color name -> graphThemeColorValue, until the theme changes
    this.pickedColor = null; // { id, css }: a kind's color in an open color window, not saved yet
    // One redraw per frame and graph, however fast a color or slider is dragged
    this.frames = new WindowFrames((tab) => tab.redraw());
    this.saveSoon = debounce(() => this.save(), GRAPH_SAVE_DELAY_MS, true);
  }

  get choices() {
    return this.plugin.settings[GRAPH_CHOICES_KEY] ?? {};
  }

  // Called with every settings change, so also after "Reset all"
  setEnabled(enabled) {
    const workspace = this.plugin.app.workspace;
    if (enabled) {
      this.layoutRef ??= workspace.on("layout-change", () => this.findGraphs());
      this.themeRef ??= workspace.on("css-change", () => this.followTheme());
      this.findGraphs();
      this.watchPointer();
      if (JSON.stringify(this.choices) !== this.lastChoices) this.redrawAll();
    } else if (this.layoutRef) {
      this.pointer?.abort();
      this.pointer = null;
      window.clearTimeout(this.hoverTimer);
      this.hoveredPath = null;
      workspace.offref(this.layoutRef);
      this.layoutRef = null;
      workspace.offref(this.themeRef);
      this.themeRef = null;
      this.themeValues.clear();
      this.pickedColor = null;
      this.frames.cancelAll();
      this.saveSoon.run?.(); // a save still waiting is done now
      const open = this.openViews();
      for (const [view, tab] of this.tabs) tab.detach(open.has(view));
      this.tabs.clear();
    }
  }

  // The file explorer drops and rebuilds its rows, so the document is watched, not each row
  watchPointer() {
    if (this.pointer) return;
    this.pointer = new AbortController();
    const { signal } = this.pointer;
    const rowPath = (target) => target?.closest?.(GRAPH_EXPLORER_ROWS)?.dataset.path ?? null;
    document.addEventListener("mouseover", (event) => this.hoverRow(rowPath(event.target)), { signal });
    document.documentElement.addEventListener("mouseleave", () => this.hoverRow(null), { signal });
  }

  hoverRow(path) {
    if (path === this.hoveredPath) return;
    this.hoveredPath = path;
    window.clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      const shown = this.choices.noListHighlight ? null : path;
      for (const tab of this.tabs.values()) tab.light(tab.isVisible ? shown : null);
    }, GRAPH_HOVER_DELAY_MS);
  }

  // Mark the folders of a file in the file explorer; null takes the marks away
  markFolders(path) {
    this.markStyleEl?.remove();
    this.markStyleEl = null;
    if (path === null || this.choices.noListHighlight) return;
    this.markStyleEl = document.head.createEl("style", { text: graphFolderMarkCss(path) });
  }

  openViews() {
    const { workspace } = this.plugin.app;
    return new Set(GRAPH_VIEW_TYPES.flatMap((type) => workspace.getLeavesOfType(type)).map((leaf) => leaf.view));
  }

  // Take up graphs opened since the last look, let go of closed ones
  findGraphs() {
    const open = this.openViews();
    for (const [view, tab] of [...this.tabs]) {
      if (open.has(view)) continue;
      this.frames.forget(tab);
      tab.detach(false);
      this.tabs.delete(view);
    }
    for (const view of open) {
      if (this.tabs.has(view) || !GraphFileTypesTab.fits(view)) continue;
      const tab = new GraphFileTypesTab(this, view);
      this.tabs.set(view, tab); // first, so a failed first drawing can still be undone
      tab.engine.render();
    }
  }

  // Also on a change between light and dark mode
  followTheme() {
    this.themeValues.clear();
    for (const tab of this.tabs.values()) tab.forgetColors();
    this.redrawAll();
  }

  redrawAll() {
    this.lastChoices = JSON.stringify(this.choices);
    for (const tab of this.tabs.values()) this.frames.request(windowOf(tab.controlsEl), tab);
  }

  // Merge new choices, show them in every graph, save once things are quiet
  change(changes) {
    this.plugin.settings[GRAPH_CHOICES_KEY] = { ...this.choices, ...changes };
    // The settings page shows the same choices; a dragged slider there must not be redrawn under the pointer
    if (!("fileSize" in changes)) this.plugin.settingTab.update();
    this.redrawAll();
    this.saveSoon();
  }

  toggleKind(kind) {
    this.change({ hidden: { ...this.choices.hidden, [kind.id]: !isGraphKindHidden(kind, this.choices) } });
  }

  setSwitch({ key, isInverted }, isOn) {
    this.change({ [key]: isOn !== isInverted });
  }

  // Color groups on or off, from the command palette
  toggleGroups() {
    this.change({ ignoreGroups: !this.choices.ignoreGroups });
  }

  // color: a color value, or null to go back to the kind's default
  setColor(kind, color) {
    const colors = { ...this.choices.colors };
    if (color === null) delete colors[kind.id];
    else colors[kind.id] = color;
    this.change({ colors });
  }

  // Kind id -> the CSS color it shows now, or null for the theme's own; the one being picked goes first
  cssOfKinds() {
    const { choices, pickedColor } = this;
    const css = new Map(graphKindsOf(choices).map((kind) => [kind.id, graphKindCss(kind, choices)]));
    if (pickedColor !== null) css.set(pickedColor.id, pickedColor.css);
    return css;
  }

  // Graph data with the choices applied, for a graph drawn once in el; an open one keeps its colors (kindColors)
  shape(data, el) {
    return shapeGraphData(data, this.choices, resolveKindColors(this.cssOfKinds(), el, new Map()));
  }

  /* The options of the window for a kind's color (ColorWindow). The open
     graphs show the color while it is picked (2026-12-30: as live as
     the plain picker it replaced); it is only shown, so when the window
     closes, they go back to the choices, which Save has changed. */
  colorOptions(kind) {
    return {
      title: `Color of ${kind.name}`,
      value: this.choices.colors?.[kind.id] ?? null,
      defaultColor: colorParts(kind.color) === null ? this.themeValueOf(kind) : kind.color,
      drawPreview: (boxEl) => ({
        show: (css) => {
          boxEl.empty();
          addKindSample(boxEl, { name: kind.name, endings: kind.endings, color: css });
          this.showPicked({ id: kind.id, css });
        },
        release: () => this.showPicked(null),
      }),
      onSave: (color) => this.setColor(kind, color),
    };
  }

  themeValueOf(kind) {
    const name = graphThemeColorOf(kind);
    if (!this.themeValues.has(name)) this.themeValues.set(name, graphThemeColorValue(name));
    return this.themeValues.get(name);
  }

  // Called by both samples of a window, light and dark: the second call changes nothing
  showPicked(picked) {
    if (picked?.id === this.pickedColor?.id && picked?.css === this.pickedColor?.css) return;
    this.pickedColor = picked;
    this.redrawAll();
  }

  // The color window from the graph's own panel: the graph behind it is not dimmed, since it shows the color too
  pickColor(kind) {
    const colorWindow = new ColorWindow(this.plugin.app, this.colorOptions(kind));
    colorWindow.setDimBackground?.(false); // internal (1.16.2 app.js: Modal)
    colorWindow.open();
  }

  showOnly(shownIds) {
    this.change({ hidden: Object.fromEntries(graphKindsOf(this.choices).map((kind) => [kind.id, !shownIds.includes(kind.id)])) });
  }

  showAll() {
    this.showOnly(graphKindsOf(this.choices).map((kind) => kind.id));
  }

  // Open the window that adds a kind (null) or edits or removes one
  editKind(kind) {
    // The window saves its color as the kind's own, so it starts from the one shown, picked on the row or not
    const shown = kind && { ...kind, color: graphKindColor(kind, this.choices) };
    new GraphKindModal(this.plugin.app, shown, {
      onSave: (saved) => this.saveKind(saved),
      onRemove: () => this.removeKind(kind),
    }).open();
  }

  saveKind(kind) {
    // The color picked in the window is the kind's own: an older choice made on its row goes
    const { [kind.id]: _, ...colors } = this.choices.colors ?? {};
    this.change({ kinds: withGraphKind(graphOwnKinds(this.choices), kind), colors });
  }

  removeKind(kind) {
    this.change({ kinds: withoutGraphKind(graphOwnKinds(this.choices), kind.id) });
  }

  // Every choice back to its default, the list of kinds too
  reset() {
    this.plugin.settings[GRAPH_CHOICES_KEY] = {};
    this.plugin.settingTab.update();
    this.redrawAll();
    this.saveSoon();
  }

  // Straight to data.json: plugin.save() would also apply every other tweak again
  save() {
    this.plugin
      .saveData(this.plugin.settings)
      .catch((error) => console.error(`${this.plugin.manifest.name}: could not save`, error));
  }
}

/* 3D graph (2026-12-26).

   A graph tab like Obsidian's, in three dimensions, global or local.

   How it works: Obsidian's graph view is a GraphEngine (filters, groups,
   panel, time-lapse, clicks, hover previews, menus) that hands its nodes to
   a renderer. graph3dViewClass() extends Obsidian's own view class and gives
   its engine a Graph3dRenderer, which answers the same calls as the 2D
   renderer. So every feature and setting of the 2D graph is Obsidian's own
   code and works here too; the settings are shared with the 2D graph, except
   the zoom, and SharedGraphOptions keeps the open graphs in step. These are
   internal classes (read in the 1.15.1 app.js, same calls in 1.16.2):
   coreGraphParts() checks them, and a tab that cannot be built shows a
   message instead.

   Kept smooth by four choices:
   - the layout runs in a worker (graph3dWorker), never on the page's thread;
   - each dot's position and size sit in a texture on the graphics card, and
     a link is only a pair of dot numbers, so a frame sends the positions
     once and draws all links in one call and all dots in another;
   - between two layout steps the dots glide, so a slow step does not show;
   - a frame is drawn only while something moves; a still graph costs nothing.

   The parts: graph3dWorker (layout), Graph3dNode, Graph3dCamera,
   Graph3dPainter (WebGL), Graph3dLabels (names, on a 2D canvas above),
   Graph3dPointer (mouse and touch), Graph3dRenderer (joins them and answers
   the engine), SharedGraphOptions (one set of options for all global
   graphs), Graph3dViews (view types, commands, ribbon icon). */

/* The layout, run in a worker. It is written as one function because its
   source text is what the worker gets (Graph3dRenderer.startWorker): it may
   use nothing from outside. scope is the worker's `self`, or a stand-in with
   postMessage and setTimeout in the tests.

   The forces are the ones of Obsidian's own layout (sim.js, 1.15.1, d3-force)
   with a third axis: a pull to the center on each axis, links as springs,
   repulsion by 1/distance, and dots kept COLLIDE_DISTANCE apart. Distant dots
   repel as one group (Barnes-Hut), found through an octree. */
function graph3dWorker(scope) {
  const TICK_MS = 1000 / 60;
  const ALPHA_MIN = 0.001; // the layout rests below this "temperature"
  const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300); // d3's default: 300 steps from 1 to rest
  const VELOCITY_KEPT = 0.6; // share of the speed kept each step (d3's default)
  const GROUP_RATIO_SQUARED = 0.81; // a cell seen under this (width / distance)² repels as one
  const MIN_DISTANCE_SQUARED = 30 * 30; // sim.js: distanceMin(30)
  const COLLIDE_DISTANCE = 2 * 60; // sim.js: radius(60) on each dot
  const COLLIDE_STRENGTH = 0.5;
  const MAX_DEPTH = 24; // dots at one spot stop splitting the octree here
  /* The steps before the first answer. The dots start in a small random ball,
     and on 1,687 dots the graph needs about 60 steps to come near its final
     size; the page shows nothing until then (Graph3dRenderer.show). */
  const WARM_UP_MS = 450; // since the newest graph: the engine sends its first one in a few parts
  const WARM_UP_LIMIT_MS = 1000; // since the first graph, however many more come
  const WARM_UP_SLICE_MS = 40; // then a newer graph that has come meanwhile is read

  let count = 0;
  let generation = 0;
  let positions = new Float32Array(0);
  let velocities = new Float32Array(0);
  let links = new Uint32Array(0);
  let linkCounts = new Uint32Array(0);
  let alpha = 0;
  let alphaTarget = 0;
  let isWarm = false; // the steps before the first answer are done
  let firstGraphTime = null;
  let newestGraphTime = null;
  let isScheduled = false;
  let held = null; // the dot the pointer holds: { index, x, y, z }
  const forces = { centerStrength: 0.1, repelStrength: 1000, linkStrength: 1, linkDistance: 250 };
  const spareBuffers = [];

  // The octree: cell 1 is the root; a child is 0 (empty), a cell, or -(dot + 1)
  let cellCapacity = 0;
  let cellCount = 0;
  let children = new Int32Array(0);
  let cellWidths = new Float32Array(0);
  let cellMasses = new Float32Array(0);
  let cellCenters = new Float32Array(0); // center of mass, 3 numbers per cell
  let sameSpot = new Int32Array(0); // dot -> next dot at the same spot, or -1
  const stack = new Int32Array(8 * (MAX_DEPTH + 2));

  function reserveCells(capacity) {
    if (capacity <= cellCapacity) return;
    const grownChildren = new Int32Array(capacity * 8);
    grownChildren.set(children);
    const grownWidths = new Float32Array(capacity);
    grownWidths.set(cellWidths);
    children = grownChildren;
    cellWidths = grownWidths;
    cellMasses = new Float32Array(capacity);
    cellCenters = new Float32Array(capacity * 3);
    cellCapacity = capacity;
  }

  function newCell(width) {
    cellCount += 1;
    if (cellCount >= cellCapacity) reserveCells(cellCapacity * 2);
    children.fill(0, cellCount * 8, cellCount * 8 + 8);
    cellWidths[cellCount] = width;
    return cellCount;
  }

  const octantOf = (dot, x, y, z) =>
    (positions[dot * 3] >= x ? 1 : 0) + (positions[dot * 3 + 1] >= y ? 2 : 0) + (positions[dot * 3 + 2] >= z ? 4 : 0);

  function insertDot(dot, rootX, rootY, rootZ, rootHalf) {
    let [cell, x, y, z, half] = [1, rootX, rootY, rootZ, rootHalf];
    for (let depth = 0; ; depth++) {
      const octant = octantOf(dot, x, y, z);
      const slot = cell * 8 + octant;
      const child = children[slot];
      if (child === 0 || (child < 0 && depth >= MAX_DEPTH)) {
        sameSpot[dot] = child === 0 ? -1 : -child - 1;
        children[slot] = -(dot + 1);
        return;
      }
      half /= 2;
      x += octant & 1 ? half : -half;
      y += octant & 2 ? half : -half;
      z += octant & 4 ? half : -half;
      if (child > 0) {
        cell = child;
        continue;
      }
      // A dot is already here: split the cell and move it one level down
      const resident = -child - 1;
      const inner = newCell(half * 2);
      children[slot] = inner;
      children[inner * 8 + octantOf(resident, x, y, z)] = child;
      cell = inner;
    }
  }

  // Mass and center of every cell; a child cell always has a higher number than its parent
  function weighCells() {
    for (let cell = cellCount; cell >= 1; cell--) {
      let [mass, x, y, z] = [0, 0, 0, 0];
      for (let slot = cell * 8; slot < cell * 8 + 8; slot++) {
        const child = children[slot];
        if (child > 0) {
          const childMass = cellMasses[child];
          mass += childMass;
          x += cellCenters[child * 3] * childMass;
          y += cellCenters[child * 3 + 1] * childMass;
          z += cellCenters[child * 3 + 2] * childMass;
        }
        for (let dot = -child - 1; dot >= 0; dot = sameSpot[dot]) {
          mass += 1;
          x += positions[dot * 3];
          y += positions[dot * 3 + 1];
          z += positions[dot * 3 + 2];
        }
      }
      cellMasses[cell] = mass;
      cellCenters[cell * 3] = x / mass;
      cellCenters[cell * 3 + 1] = y / mass;
      cellCenters[cell * 3 + 2] = z / mass;
    }
  }

  function buildTree() {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let at = 0; at < count * 3; at++) {
      const axis = at % 3;
      low[axis] = Math.min(low[axis], positions[at]);
      high[axis] = Math.max(high[axis], positions[at]);
    }
    const half = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]) / 2 + 1;
    reserveCells(count * 2 + 16);
    cellCount = 0;
    newCell(half * 2);
    for (let dot = 0; dot < count; dot++) {
      insertDot(dot, (low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2, half);
    }
    weighCells();
  }

  // Push one dot away from another dot: the repulsion, and more while they overlap
  function repelFromDot(at, other, repulsion) {
    let dx = positions[at] - positions[other * 3];
    let dy = positions[at + 1] - positions[other * 3 + 1];
    let dz = positions[at + 2] - positions[other * 3 + 2];
    if (dx === 0 && dy === 0 && dz === 0) {
      // Two dots at one spot: any direction, as long as it is not the same one every time
      dx = Math.random() - 0.5;
      dy = Math.random() - 0.5;
      dz = Math.random() - 0.5;
    }
    const squared = dx * dx + dy * dy + dz * dz;
    // d3: under the minimum distance the force stops growing
    let push = repulsion / (squared < MIN_DISTANCE_SQUARED ? Math.sqrt(MIN_DISTANCE_SQUARED * squared) : squared);
    if (squared < COLLIDE_DISTANCE * COLLIDE_DISTANCE) {
      const distance = Math.sqrt(squared);
      push += ((COLLIDE_DISTANCE - distance) / distance) * COLLIDE_STRENGTH * 0.5 * Math.min(1, alpha * 4);
    }
    velocities[at] += dx * push;
    velocities[at + 1] += dy * push;
    velocities[at + 2] += dz * push;
  }

  function repel(dot, repulsion) {
    const at = dot * 3;
    let depth = 0;
    stack[depth++] = 1;
    while (depth > 0) {
      const cell = stack[--depth];
      const dx = positions[at] - cellCenters[cell * 3];
      const dy = positions[at + 1] - cellCenters[cell * 3 + 1];
      const dz = positions[at + 2] - cellCenters[cell * 3 + 2];
      const squared = dx * dx + dy * dy + dz * dz;
      const width = cellWidths[cell];
      const reach = COLLIDE_DISTANCE + width * 1.75; // a cell's corner is at most √3 widths away
      if (width * width < squared * GROUP_RATIO_SQUARED && squared > reach * reach) {
        const push = (repulsion * cellMasses[cell]) / squared;
        velocities[at] += dx * push;
        velocities[at + 1] += dy * push;
        velocities[at + 2] += dz * push;
        continue;
      }
      for (let slot = cell * 8; slot < cell * 8 + 8; slot++) {
        const child = children[slot];
        if (child > 0) stack[depth++] = child;
        for (let other = -child - 1; other >= 0; other = sameSpot[other]) {
          if (other !== dot) repelFromDot(at, other, repulsion);
        }
      }
    }
  }

  // d3's link force: the end with fewer links moves more, and hubs are pulled softly
  function pullLinks() {
    for (let at = 0; at < links.length; at += 2) {
      const source = links[at] * 3;
      const target = links[at + 1] * 3;
      const dx = positions[target] + velocities[target] - positions[source] - velocities[source];
      const dy = positions[target + 1] + velocities[target + 1] - positions[source + 1] - velocities[source + 1];
      const dz = positions[target + 2] + velocities[target + 2] - positions[source + 2] - velocities[source + 2];
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-3;
      const sourceLinks = linkCounts[links[at]];
      const targetLinks = linkCounts[links[at + 1]];
      const strength = forces.linkStrength / Math.min(sourceLinks, targetLinks);
      const pull = ((length - forces.linkDistance) / length) * alpha * strength;
      const targetShare = sourceLinks / (sourceLinks + targetLinks);
      velocities[target] -= dx * pull * targetShare;
      velocities[target + 1] -= dy * pull * targetShare;
      velocities[target + 2] -= dz * pull * targetShare;
      velocities[source] += dx * pull * (1 - targetShare);
      velocities[source + 1] += dy * pull * (1 - targetShare);
      velocities[source + 2] += dz * pull * (1 - targetShare);
    }
  }

  function step() {
    alpha += (alphaTarget - alpha) * ALPHA_DECAY;
    buildTree();
    const repulsion = Math.max(forces.repelStrength, 1) * alpha;
    for (let dot = 0; dot < count; dot++) repel(dot, repulsion);
    pullLinks();
    for (let at = 0; at < count * 3; at++) {
      velocities[at] = (velocities[at] - positions[at] * forces.centerStrength * alpha) * VELOCITY_KEPT;
      positions[at] += velocities[at];
    }
    if (held && held.index < count) {
      positions.set([held.x, held.y, held.z], held.index * 3);
      velocities.fill(0, held.index * 3, held.index * 3 + 3);
    }
  }

  function sendPositions() {
    let copy = spareBuffers.pop();
    if (copy?.length !== positions.length) copy = new Float32Array(positions.length);
    copy.set(positions);
    // Handed over, not copied; the page sends it back once read ("buffer")
    scope.postMessage({ generation, positions: copy }, [copy.buffer]);
  }

  // One slice of the steps before the first answer; isWarm once they are enough
  function warmUp(start) {
    let now = start;
    do {
      step();
      now = Date.now();
    } while (alpha > ALPHA_MIN && now - start < WARM_UP_SLICE_MS);
    isWarm = alpha <= ALPHA_MIN || now - newestGraphTime >= WARM_UP_MS || now - firstGraphTime >= WARM_UP_LIMIT_MS;
  }

  function run() {
    isScheduled = false;
    if (count === 0) return;
    const start = Date.now();
    if (isWarm) step();
    else warmUp(start);
    if (!isWarm) {
      schedule(0);
      return;
    }
    sendPositions();
    if (alpha > ALPHA_MIN || alphaTarget > 0) schedule(Math.max(0, TICK_MS - (Date.now() - start)));
  }

  function schedule(delay) {
    if (isScheduled) return;
    isScheduled = true;
    scope.setTimeout(run, delay);
  }

  function heatUp(least) {
    alpha = Math.max(alpha, least);
    schedule(0);
  }

  /* A new set of dots and links; a dot that was there before keeps its place
     and speed. Before the first answer all start anew: the page has only the
     starts, so what it adds beside a dot would land where that dot was. */
  function setGraph(message) {
    const { previous, starts } = message;
    const oldPositions = positions;
    const oldVelocities = velocities;
    generation = message.generation;
    count = previous.length;
    newestGraphTime = Date.now();
    firstGraphTime ??= newestGraphTime;
    positions = new Float32Array(starts);
    velocities = new Float32Array(count * 3);
    for (let dot = 0; dot < count; dot++) {
      const old = previous[dot] * 3;
      if (old < 0 || !isWarm) continue;
      positions.set(oldPositions.subarray(old, old + 3), dot * 3);
      velocities.set(oldVelocities.subarray(old, old + 3), dot * 3);
    }
    links = message.links;
    linkCounts = new Uint32Array(count);
    for (const dot of links) linkCounts[dot] += 1;
    sameSpot = new Int32Array(count).fill(-1);
    held = null;
    heatUp(isWarm ? 0.3 : 1); // 0.3: what Obsidian's renderer asks for after a change
  }

  scope.onmessage = ({ data }) => {
    if (data.type === "graph") setGraph(data);
    else if (data.type === "buffer") spareBuffers.splice(0, Infinity, data.positions);
    else if (data.type === "forces") {
      Object.assign(forces, data.forces);
      if (count > 0) heatUp(0.3);
    } else if (data.type === "hold") {
      held = data.held;
      alphaTarget = held ? 0.3 : 0; // while a dot is dragged the others follow it
      heatUp(held ? 0.3 : 0);
    }
  };
}

// ---- 3D graph: numbers ----
const GRAPH3D_TYPES = { graph: "graph-3d", localgraph: "localgraph-3d" }; // Obsidian's view type -> ours
const GRAPH3D_ICON = "rotate-3d";
const GRAPH_CORE_ICON = "lucide-git-fork"; // the ribbon button of Obsidian's own graph (1.16.2 app.js)
const GRAPH3D_RIBBON_TITLE = "Open 3D graph"; // also part of the button's id in the ribbon (addRibbonIcon, 1.16.2 app.js)
const GRAPH3D_FIELD_OF_VIEW = Math.PI / 4;
const GRAPH3D_MAX_PITCH = 1.55; // just under straight up or down, where left and right would flip
const GRAPH3D_MIN_DISTANCE = 60; // nearer than this, zooming in moves forward instead
const GRAPH3D_MAX_DISTANCE = 200000;
const GRAPH3D_TURN_PER_PX = 0.006; // radians, at a turn speed of 100%
const GRAPH3D_TURN_PER_KEY_MS = 0.0014; // radians, while an arrow key is held, at 100%
const GRAPH3D_ZOOM_PER_NOTCH = 1.25; // one wheel notch (120), at a zoom speed of 100%
const GRAPH3D_ZOOM_PER_KEY_MS = 0.0016; // exponent of the zoom factor, while + or - is held, at 100%
const GRAPH3D_WHEEL_LINE_PX = 40; // deltaMode 1 counts lines
const GRAPH3D_WHEEL_PAGE_PX = 800; // deltaMode 2 counts pages
const GRAPH3D_CLICK_SLOP_PX = 5; // a press that moves less is a click (as in Obsidian's renderer)
const GRAPH3D_PICK_SLACK_PX = 5; // a dot reacts this far around it, so small ones can be hit
const GRAPH3D_MAX_PIXEL_RATIO = 2; // sharper than this costs a lot and shows nothing
const GRAPH3D_TEXTURE_WIDTH = 1024; // dots per texture row; the shaders use the same number
// Names are drawn into pictures at a few font sizes, each this many times the one before
const GRAPH3D_LABEL_SIZE_STEP = Math.pow(2, 1 / 3);
const GRAPH3D_LABEL_MAX_SIZE = 160; // canvas pixels; a picture is not drawn larger, only stretched, to save memory
const GRAPH3D_LABEL_NEW_PER_FRAME = 8; // pictures drawn in one frame at most, so many new names do not stop the graph
const GRAPH3D_PICTURES_PER_NAME = 3; // pictures kept, for each name that may show at once; the ones unused the longest go first
const GRAPH3D_LABEL_RIM = 3; // canvas pixels, the line around the letters
const GRAPH3D_LABEL_MEASURE_SIZE = 16; // font size the names are measured at
// The font of the names in Obsidian's 2D graph (GraphNode.getTextStyle, 1.15.1 app.js), not the theme's
const GRAPH3D_LABEL_FONT =
  'ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, "Inter", "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Microsoft YaHei Light", sans-serif';
const GRAPH3D_FIT_SHARE = 0.96; // "fit" shows this share of the dots; a few far orphans do not count
const GRAPH3D_WAITING_CLASS = "graph-3d-waiting"; // on the canvases until the graph fades in (CSS_GRAPH_3D)
const GRAPH3D_REST = 0.05; // units: a glide shorter than this is over

/* The settings of the 3D graph's look and speed, as the numbers its code
   uses. Graph3dViews.tuning is the one object all graphs read; it is worked
   out only when the settings change. */
function graph3dTuning(settings) {
  return {
    nameCount: settings.graphNameCount,
    pictureCount: GRAPH3D_PICTURES_PER_NAME * settings.graphNameCount,
    nameLength: settings.graphNameLength,
    linkStrength: settings.graphLinkStrength / 100, // opacity: links overlap much more in depth than on a plane
    unlitStrength: settings.graphUnlitStrength / 100, // what stays of a dot or link that is not lit
    depthFade: settings.graphDepthFade / 100, // how much of the color the farthest dots lose, as depth cue
    turnSpeed: settings.graphTurnSpeed / 100,
    zoomSpeed: settings.graphZoomSpeed / 100,
  };
}

const isSameTuning = (first, second) => Object.keys(first).every((name) => first[name] === second[name]);

/* Height of a name in the canvas's pixels, by the 2D graph's own numbers:
   14 and a quarter of the dot's size, growing with the zoom; the hovered one
   never gets smaller than that. scale: canvas pixels per unit at the dot. */
function graph3dLabelSize(dotSize, scale, isFocus) {
  const zoom = Math.sqrt(scale);
  return (14 + dotSize / 4) * (isFocus ? Math.max(1, zoom) : zoom);
}

// A name cut to this many letters, the three dots among them
const graph3dShortName = (text, letters) => (text.length <= letters ? text : `${text.slice(0, letters - 1)}…`);

// The font size a name's picture is drawn at: the first step not under the size it is shown at
function graph3dPictureSize(size) {
  const step = Math.ceil(Math.log(size) / Math.log(GRAPH3D_LABEL_SIZE_STEP));
  return Math.min(GRAPH3D_LABEL_MAX_SIZE, Math.pow(GRAPH3D_LABEL_SIZE_STEP, step));
}

// The part of the way covered in `ms`, for a move that covers 63% of it every `slowness` ms
const glideShare = (ms, slowness) => 1 - Math.exp(-ms / slowness);

// The camera's axes in the graph's space: right, up, and back (from the target to the eye)
function graph3dAxes(yaw, pitch) {
  const [sinYaw, cosYaw, sinPitch, cosPitch] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  return {
    right: [cosYaw, 0, -sinYaw],
    up: [-sinPitch * sinYaw, cosPitch, -sinPitch * cosYaw],
    back: [cosPitch * sinYaw, sinPitch, cosPitch * cosYaw],
  };
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/* Middle and radius of the ball around most dots (GRAPH3D_FIT_SHARE of
   them), so a few far ones do not make the rest tiny */
function graph3dBounds(positions, count) {
  if (count === 0) return { center: [0, 0, 0], radius: 1 };
  const center = [0, 0, 0];
  for (let at = 0; at < count * 4; at += 4) {
    for (let axis = 0; axis < 3; axis++) center[axis] += positions[at + axis] / count;
  }
  const distances = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    const at = index * 4;
    distances[index] = Math.hypot(positions[at] - center[0], positions[at + 1] - center[1], positions[at + 2] - center[2]);
  }
  distances.sort();
  return { center, radius: Math.max(distances[Math.floor((count - 1) * GRAPH3D_FIT_SHARE)], 100) };
}

// A random point in a ball of this radius, evenly spread
function randomInBall(radius) {
  const height = Math.random() * 2 - 1;
  const angle = Math.random() * 2 * Math.PI;
  const flat = Math.sqrt(1 - height * height);
  const distance = radius * Math.cbrt(Math.random());
  return [distance * flat * Math.cos(angle), distance * height, distance * flat * Math.sin(angle)];
}

/* A dot. The fields and methods Obsidian's engine and GraphFileTypesTab read
   have the names and results of its own GraphNode (1.15.1 app.js). */
class Graph3dNode {
  constructor(renderer, id, type) {
    this.renderer = renderer;
    this.id = id;
    this.type = type;
    this.color = null; // { a, rgb } of a color group or a file kind
    this.weight = 0;
    this.index = -1; // its place in the arrays and textures
    this.forward = Object.create(null); // id -> link that starts here
    this.reverse = Object.create(null); // id -> link that ends here
    this.linkCount = 0; // how many dots it is linked to
    this.labelOpacity = 0;
    this.litLevel = 0; // 1: lit, 0: not; between while it changes
    this.labelWidth = null; // of its name, in font sizes; measured when first shown
  }

  getSize() {
    return this.renderer.fNodeSizeMult * Math.max(8, Math.min(Math.sqrt(this.weight + 1) * 3, 30));
  }

  getRelated() {
    return [...Object.keys(this.forward), ...Object.keys(this.reverse)];
  }

  getDisplayText() {
    const name = this.type === "tag" ? this.id : this.id.slice(this.id.lastIndexOf("/") + 1);
    return name.replace(/\.md$/, "");
  }

  getFillColor() {
    const { colors } = this.renderer;
    if (this.type === "focused" && colors.fillFocused.a > 0) return colors.fillFocused;
    if (this.color && this.type !== "focused") return this.color;
    const typeColors = { tag: colors.fillTag, unresolved: colors.fillUnresolved, attachment: colors.fillAttachment };
    return typeColors[this.type] ?? colors.fill;
  }
}

/* Where the graph is seen from: an eye circling a target point. Each value
   has a goal it glides to, so every move is smooth. Pixels are the canvas's
   own (device pixels). */
class Graph3dCamera {
  constructor() {
    this.now = { yaw: 0.6, pitch: 0.35, distance: 3000, target: [0, 0, 0] };
    this.goal = { yaw: 0.6, pitch: 0.35, distance: 3000, target: [0, 0, 0] };
    this.spin = [0, 0]; // yaw and pitch per ms, left over after a drag is let go
    this.resize(1, 1);
    this.updateAxes();
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    // Pixels per unit at distance 1, from the shorter side, so a narrow tab fits the graph too
    this.focal = Math.min(width, height) / 2 / Math.tan(GRAPH3D_FIELD_OF_VIEW / 2);
  }

  updateAxes() {
    Object.assign(this, graph3dAxes(this.now.yaw, this.now.pitch));
  }

  // Pixels per unit at the target
  get scale() {
    return this.focal / this.now.distance;
  }

  turn(yaw, pitch) {
    this.goal.yaw += yaw;
    this.goal.pitch = Math.max(-GRAPH3D_MAX_PITCH, Math.min(GRAPH3D_MAX_PITCH, this.goal.pitch + pitch));
  }

  // Move the target by pixels on the screen, so what is under the pointer follows it
  pan(x, y) {
    const units = this.goal.distance / this.focal;
    for (let axis = 0; axis < 3; axis++) this.goal.target[axis] += (-x * this.right[axis] + y * this.up[axis]) * units;
  }

  /* Zoom by a factor (under 1: nearer) towards a point in the graph. Past
     the nearest distance the target moves on, so one can fly through. */
  zoom(factor, towards) {
    const { goal } = this;
    const wanted = goal.distance * factor;
    if (factor < 1 && towards) {
      for (let axis = 0; axis < 3; axis++) goal.target[axis] += (towards[axis] - goal.target[axis]) * (1 - factor);
    }
    if (wanted < GRAPH3D_MIN_DISTANCE) {
      for (let axis = 0; axis < 3; axis++) goal.target[axis] -= this.back[axis] * (GRAPH3D_MIN_DISTANCE - wanted);
    }
    goal.distance = Math.max(GRAPH3D_MIN_DISTANCE, Math.min(GRAPH3D_MAX_DISTANCE, wanted));
  }

  lookAt(target, distance) {
    this.goal.target = [...target];
    this.goal.distance = distance;
    this.spin = [0, 0];
  }

  fit({ center, radius }) {
    this.lookAt(center, (radius * 1.15) / Math.sin(GRAPH3D_FIELD_OF_VIEW / 2));
  }

  jumpToGoal() {
    this.now = { ...this.goal, target: [...this.goal.target] };
    this.updateAxes();
  }

  // One frame of gliding; false once the camera rests
  advance(ms) {
    const { now, goal, spin } = this;
    if (spin[0] !== 0 || spin[1] !== 0) {
      this.turn(spin[0] * ms, spin[1] * ms);
      const kept = Math.exp(-ms / 260);
      this.spin = Math.hypot(...spin) * kept < 2e-5 ? [0, 0] : [spin[0] * kept, spin[1] * kept];
    }
    const turnShare = glideShare(ms, 45);
    const moveShare = glideShare(ms, 110);
    now.yaw += (goal.yaw - now.yaw) * turnShare;
    now.pitch += (goal.pitch - now.pitch) * turnShare;
    now.distance += (goal.distance - now.distance) * moveShare;
    let left = Math.abs(goal.distance - now.distance);
    for (let axis = 0; axis < 3; axis++) {
      now.target[axis] += (goal.target[axis] - now.target[axis]) * moveShare;
      left += Math.abs(goal.target[axis] - now.target[axis]);
    }
    this.updateAxes();
    const turnLeft = Math.abs(goal.yaw - now.yaw) + Math.abs(goal.pitch - now.pitch);
    return turnLeft > 1e-4 || left > now.distance * 1e-4;
  }

  // A graph point as [x, y, depth]: pixels from the top left, and units in front of the eye
  project(x, y, z) {
    const { target, distance } = this.now;
    const from = [x - target[0], y - target[1], z - target[2]];
    const depth = distance - dot3(from, this.back);
    const scale = this.focal / depth;
    return [this.width / 2 + dot3(from, this.right) * scale, this.height / 2 - dot3(from, this.up) * scale, depth];
  }

  // The graph point under a pixel at a depth (default: the target's)
  unproject(x, y, depth = this.now.distance) {
    const { target, distance } = this.now;
    const units = depth / this.focal;
    const right = (x - this.width / 2) * units;
    const up = (this.height / 2 - y) * units;
    return target.map((value, axis) => value + this.right[axis] * right + this.up[axis] * up + this.back[axis] * (distance - depth));
  }
}

// ---- 3D graph: shaders ----
/* Shared by the three programs. A dot's data sits in two textures, one texel
   per dot: places (x, y, z, radius) and looks (red, green, blue, how lit). eye()
   gives the point as the eye sees it: x right, y up, z towards the viewer. */
const GRAPH3D_SHADER_HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D places;
uniform sampler2D looks;
uniform mat3 axes;
uniform vec3 target;
uniform float distanceToTarget;
uniform float focal;
uniform vec2 viewport;
uniform float sizeScale;
uniform float fade;
uniform vec2 haze;
uniform vec3 background;
uniform int focus;
uniform float unlitStrength;
uniform float depthFade;

ivec2 texelOf(int dot) { return ivec2(dot % ${GRAPH3D_TEXTURE_WIDTH}, dot / ${GRAPH3D_TEXTURE_WIDTH}); }
vec3 eye(vec3 place) { return (place - target) * axes - vec3(0.0, 0.0, distanceToTarget); }
// The nearest visible depth, 2% of the way to the target
float near() { return max(distanceToTarget * 0.02, 1.0); }
vec4 onScreen(vec3 seen) {
  float far = distanceToTarget * 50.0 + 100000.0;
  float depth = (seen.z * (far + near()) + 2.0 * far * near()) / (near() - far);
  return vec4(seen.xy * focal * 2.0 / viewport, depth, -seen.z);
}
// 1 for the nearest dots, down to what depthFade leaves for the farthest
float clearness(float depth) { return 1.0 - depthFade * smoothstep(haze.x, haze.y, depth); }
`;

/* A dot is a square facing the viewer, cut to a disc and shaded as a ball.
   gl_InstanceID is the dot, gl_VertexID one of the square's 4 corners. */
const GRAPH3D_DOT_VERTEX = `${GRAPH3D_SHADER_HEAD}
uniform vec3 focusColor;
out vec2 fromCenter;
flat out float radius;
flat out vec3 color;
flat out float hasRing;
void main() {
  vec4 place = texelFetch(places, texelOf(gl_InstanceID), 0);
  vec4 look = texelFetch(looks, texelOf(gl_InstanceID), 0);
  vec3 seen = eye(place.xyz);
  bool isFocus = gl_InstanceID == focus && fade > 0.0;
  radius = max(place.w * sizeScale * focal / -seen.z, 1.3);
  hasRing = isFocus ? 1.0 : 0.0;
  float shown = mix(1.0, mix(unlitStrength, 1.0, look.a), fade);
  // A lit dot stays clear however far it is
  float clear = mix(clearness(-seen.z), 1.0, look.a * fade * 0.8);
  color = mix(background, isFocus ? focusColor : look.rgb, shown * clear);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  fromCenter = corner * (radius + 4.0);
  if (-seen.z < near()) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  gl_Position = onScreen(seen);
  // The square stands at the front of the ball, so links to the far side do not cross it
  vec4 front = onScreen(seen + vec3(0.0, 0.0, min(place.w * sizeScale, -seen.z - near())));
  gl_Position.z = front.z / front.w * gl_Position.w;
  gl_Position.xy += fromCenter * 2.0 / viewport * gl_Position.w;
}`;
const GRAPH3D_DOT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 fromCenter;
flat in float radius;
flat in vec3 color;
flat in float hasRing;
uniform vec3 ringColor;
out vec4 result;
void main() {
  float away = length(fromCenter);
  float edge = radius + hasRing * 3.0;
  float cover = clamp(edge - away + 0.5, 0.0, 1.0);
  if (cover <= 0.0) discard;
  float bulge = sqrt(max(0.0, 1.0 - away * away / (radius * radius)));
  // Light from the upper left, soft enough to keep the group's color readable
  float light = 0.74 + 0.26 * bulge + 0.12 * dot(fromCenter / radius, vec2(-0.6, 0.8));
  vec3 ball = color * mix(1.0, light, clamp(radius / 4.0, 0.0, 1.0));
  // The cover becomes how many of the pixel's samples are drawn (alpha to coverage)
  result = vec4(away > radius + 1.0 ? ringColor : ball, cover);
}`;

/* A link is a strip of 4 corners between its two dots, always the same
   width on screen; it ends at the edge of its dots, as in the 2D graph. */
const GRAPH3D_LINK_BODY = `${GRAPH3D_SHADER_HEAD}
layout(location = 0) in uvec2 ends;
uniform float lineWidth;
uniform float linkStrength;
uniform vec4 lineColor;
uniform vec4 focusColor;
out vec4 color;
bool linkEnds(out vec3 start, out vec3 stop) {
  vec4 startPlace = texelFetch(places, texelOf(int(ends.x)), 0);
  vec4 stopPlace = texelFetch(places, texelOf(int(ends.y)), 0);
  start = eye(startPlace.xyz);
  stop = eye(stopPlace.xyz);
  vec3 way = stop - start;
  float span = length(way);
  float startRadius = startPlace.w * sizeScale;
  float stopRadius = stopPlace.w * sizeScale;
  if (span <= startRadius + stopRadius) return false;
  /* The link leaves its dot at the edge one sees, not at the ball's surface:
     a link coming towards the viewer would else be drawn across the ball.
     The flatter the way on the screen, the longer the part left out. */
  float flatness = max(length(way.xy) / span, 0.05);
  float startCut = startRadius / flatness;
  float stopCut = stopRadius / flatness;
  if (startCut + stopCut >= span) return false;
  start += way / span * startCut;
  stop -= way / span * stopCut;
  // Cut at the nearest visible depth: behind the eye a line would flip over
  float limit = -near();
  if (start.z > limit && stop.z > limit) return false;
  if (start.z > limit) start = mix(start, stop, (start.z - limit) / (start.z - stop.z));
  else if (stop.z > limit) stop = mix(stop, start, (stop.z - limit) / (stop.z - start.z));
  return true;
}
vec4 linkColor(vec4 plain, float depth) {
  int first = int(ends.x);
  int second = int(ends.y);
  bool isFocus = focus >= 0 && (first == focus || second == focus);
  float lit = isFocus ? 1.0 : 0.0;
  if (focus < 0) lit = min(texelFetch(looks, texelOf(first), 0).a, texelFetch(looks, texelOf(second), 0).a);
  float shown = mix(1.0, mix(unlitStrength / 2.0, 1.0, lit), fade);
  float strength = plain.a * linkStrength * shown * clearness(depth);
  vec4 quiet = vec4(plain.rgb, strength);
  return isFocus ? mix(quiet, focusColor, fade) : quiet;
}
void hide() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  color = vec4(0.0);
}
`;
const GRAPH3D_LINE_VERTEX = `${GRAPH3D_LINK_BODY}
void main() {
  vec3 start;
  vec3 stop;
  if (!linkEnds(start, stop)) { hide(); return; }
  bool atStart = gl_VertexID < 2;
  vec4 startSpot = onScreen(start);
  vec4 stopSpot = onScreen(stop);
  vec2 along = (stopSpot.xy / stopSpot.w - startSpot.xy / startSpot.w) * viewport;
  along = normalize(along + vec2(1e-6));
  vec2 side = vec2(-along.y, along.x) * ((gl_VertexID & 1) == 0 ? 1.0 : -1.0);
  gl_Position = atStart ? startSpot : stopSpot;
  // Thinner than one pixel cannot be drawn: the line gets fainter instead
  gl_Position.xy += side * max(lineWidth, 1.0) / viewport * gl_Position.w;
  color = linkColor(lineColor, atStart ? -start.z : -stop.z);
  color.a *= min(lineWidth, 1.0);
}`;
// The arrow of Obsidian's 2D graph: tip at the target's edge, two halves with a notch
const GRAPH3D_ARROW_VERTEX = `${GRAPH3D_LINK_BODY}
uniform float arrowScale;
const vec2 shape[6] = vec2[6](vec2(0, 0), vec2(-4, -2), vec2(-3, 0), vec2(0, 0), vec2(-3, 0), vec2(-4, 2));
void main() {
  vec3 start;
  vec3 stop;
  if (!linkEnds(start, stop)) { hide(); return; }
  vec4 startSpot = onScreen(start);
  vec4 stopSpot = onScreen(stop);
  vec2 along = (stopSpot.xy / stopSpot.w - startSpot.xy / startSpot.w) * viewport / 2.0;
  vec2 corner = shape[gl_VertexID] * arrowScale;
  // No room for an arrow between the two dots
  if (length(along) < arrowScale * 4.0) { hide(); return; }
  along = normalize(along);
  gl_Position = stopSpot;
  gl_Position.xy += (along * corner.x + vec2(-along.y, along.x) * corner.y) * 2.0 / viewport * gl_Position.w;
  color = linkColor(lineColor, -stop.z);
}`;
const GRAPH3D_LINK_FRAGMENT = `#version 300 es
precision highp float;
in vec4 color;
out vec4 result;
void main() {
  if (color.a <= 0.002) discard;
  result = color;
}`;

// 0xrrggbb as three 0-1 numbers
const rgbParts = (rgb) => [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255];

/* Draws the graph with WebGL2 on one canvas. It holds only what is on the
   graphics card; setDots() and setLinks() fill it, draw() uses it. */
class Graph3dPainter {
  constructor(canvas) {
    this.canvas = canvas;
    // alpha: false, since dots fade towards the background's color, not to transparent
    this.gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
    if (!this.gl) throw new Error("WebGL2 is not available");
    try {
      this.buildPrograms();
    } catch (error) {
      this.destroy();
      throw error;
    }
    this.dotCount = 0;
    this.textureRows = 0;
    this.lineCount = 0;
    this.arrowCount = 0;
  }

  buildPrograms() {
    const { gl } = this;
    this.dots = this.buildProgram(GRAPH3D_DOT_VERTEX, GRAPH3D_DOT_FRAGMENT);
    this.lines = this.buildProgram(GRAPH3D_LINE_VERTEX, GRAPH3D_LINK_FRAGMENT);
    this.arrows = this.buildProgram(GRAPH3D_ARROW_VERTEX, GRAPH3D_LINK_FRAGMENT);
    this.dotArray = gl.createVertexArray(); // no attributes: the shader reads everything from the textures
    this.lineArray = this.buildLinkArray();
    this.arrowArray = this.buildLinkArray();
    this.places = this.buildTexture();
    this.looks = this.buildTexture();
  }

  // { program, at(name) }: at() looks a uniform's location up once
  buildProgram(vertexSource, fragmentSource) {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`3D graph shader: ${gl.getShaderInfoLog(shader)}`);
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`3D graph shader program: ${gl.getProgramInfoLog(program)}`);
    }
    const locations = new Map();
    const at = (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
      return locations.get(name);
    };
    return { program, at };
  }

  buildLinkArray() {
    const { gl } = this;
    const array = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1); // the same pair of dots for all corners of a link
    gl.bindVertexArray(null);
    return { array, buffer };
  }

  buildTexture() {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }

  // Room for this many dots; both arrays are then sent whole rows at a time
  reserveDots(count) {
    const { gl } = this;
    this.dotCount = count;
    this.textureRows = Math.max(1, Math.ceil(count / GRAPH3D_TEXTURE_WIDTH));
    gl.bindTexture(gl.TEXTURE_2D, this.places);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GRAPH3D_TEXTURE_WIDTH, this.textureRows, 0, gl.RGBA, gl.FLOAT, null);
    gl.bindTexture(gl.TEXTURE_2D, this.looks);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, GRAPH3D_TEXTURE_WIDTH, this.textureRows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  // places: Float32Array, 4 numbers per dot; looks: Uint8Array, 4 per dot; both padded to whole rows
  sendPlaces(places) {
    this.sendTexture(this.places, this.gl.FLOAT, places);
  }

  sendLooks(looks) {
    this.sendTexture(this.looks, this.gl.UNSIGNED_BYTE, looks);
  }

  sendTexture(texture, type, data) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRAPH3D_TEXTURE_WIDTH, this.textureRows, gl.RGBA, type, data);
  }

  // Pairs of dot numbers: the links drawn as lines (one per pair of dots), and all of them for the arrows
  setLinks(linePairs, arrowPairs) {
    const { gl } = this;
    this.lineCount = linePairs.length / 2;
    this.arrowCount = arrowPairs.length / 2;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineArray.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, linePairs, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.arrowArray.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, arrowPairs, gl.STATIC_DRAW);
  }

  /* One frame. look: { camera, sizeScale, fade, focus, haze, background,
     colors, lineWidth, hasArrows, tuning }; colors are the renderer's
     { a, rgb }, tuning is Graph3dViews.tuning. */
  draw(look) {
    const { gl, canvas } = this;
    const { colors } = look;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...rgbParts(look.background), 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.dotCount === 0) return;
    gl.enable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.looks);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.places);

    // Dots first: solid, they hide the links behind them
    this.useProgram(this.dots, look);
    gl.uniform3fv(this.dots.at("focusColor"), rgbParts(colors.fillHighlight.rgb));
    gl.uniform3fv(this.dots.at("ringColor"), rgbParts(colors.circle.rgb));
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.bindVertexArray(this.dotArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.dotCount);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.useProgram(this.lines, look);
    this.setLinkColors(this.lines, colors.line, look);
    gl.uniform1f(this.lines.at("lineWidth"), look.lineWidth);
    gl.bindVertexArray(this.lineArray.array);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lineCount);
    if (look.hasArrows) {
      this.useProgram(this.arrows, look);
      this.setLinkColors(this.arrows, colors.arrow, look);
      gl.uniform1f(this.arrows.at("arrowScale"), 2 * Math.sqrt(look.lineWidth));
      gl.bindVertexArray(this.arrowArray.array);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.arrowCount);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  setLinkColors({ at }, plain, { colors, tuning }) {
    const highlight = colors.lineHighlight;
    this.gl.uniform1f(at("linkStrength"), tuning.linkStrength);
    this.gl.uniform4f(at("lineColor"), ...rgbParts(plain.rgb), plain.a);
    this.gl.uniform4f(at("focusColor"), ...rgbParts(highlight.rgb), highlight.a);
  }

  // The uniforms all three programs share (GRAPH3D_SHADER_HEAD)
  useProgram({ program, at }, { camera, sizeScale, fade, focus, haze, background, tuning }) {
    const { gl } = this;
    gl.useProgram(program);
    gl.uniform1i(at("places"), 0);
    gl.uniform1i(at("looks"), 1);
    gl.uniformMatrix3fv(at("axes"), false, [...camera.right, ...camera.up, ...camera.back]);
    gl.uniform3fv(at("target"), camera.now.target);
    gl.uniform1f(at("distanceToTarget"), camera.now.distance);
    gl.uniform1f(at("focal"), camera.focal);
    gl.uniform2f(at("viewport"), camera.width, camera.height);
    gl.uniform1f(at("sizeScale"), sizeScale);
    gl.uniform1f(at("fade"), fade);
    gl.uniform1i(at("focus"), focus);
    gl.uniform2f(at("haze"), ...haze);
    gl.uniform3fv(at("background"), rgbParts(background));
    gl.uniform1f(at("unlitStrength"), tuning.unlitStrength);
    gl.uniform1f(at("depthFade"), tuning.depthFade);
  }

  // Free the graphics card at once; the browser allows only a few of these canvases
  destroy() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/* The names of the dots, on a 2D canvas over the graph. Names overlap badly
   in depth, so the nearest ones are placed first and one that would cover
   another is left out; each fades in and out, so nothing blinks.
   While one zooms or turns, every name changes size in every frame, and
   the browser draws the letters again for each new font size: 33 to 67 ms
   per frame with 70 names (measured 2026-12-26). So each name is drawn
   once into a picture, which is then only moved and scaled. */
class Graph3dLabels {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.isEmpty = true;
    this.pictures = new Map(); // node -> its picture (drawPicture), the last used at the end
    this.newPictureCount = 0; // drawn in this frame
    this.frameNumber = 0;
    this.nameLength = null; // the letters a name was cut to when the names were measured
  }

  /* Draw the names for this frame; true while one is still fading.
     look: { ms, textColor, background, isLit(node), fade } */
  draw(nodes, places, renderer, look) {
    const { context, canvas } = this;
    const { tuning } = renderer;
    if (this.nameLength !== tuning.nameLength) {
      this.nameLength = tuning.nameLength;
      for (const node of nodes) node.labelWidth = null;
    }
    this.frameNumber += 1;
    const focus = renderer.getHighlightNode();
    const candidates = this.findCandidates(nodes, places, renderer, look);
    if (!this.isEmpty) context.clearRect(0, 0, canvas.width, canvas.height);
    this.isEmpty = true;

    const taken = []; // boxes already covered by a name
    let isFading = false;
    this.newPictureCount = 0;
    const share = glideShare(look.ms, 90);
    for (const { node, x, y, radius, scale, wanted } of candidates) {
      const isFocus = node === focus;
      const size = graph3dLabelSize(node.getSize(), scale, isFocus);
      const text = this.textOf(node, isFocus);
      // Measured once and kept in font sizes; the hovered dot's uncut name is measured each time
      if (!isFocus) node.labelWidth ??= this.measure(text);
      const width = (isFocus ? this.measure(text) : node.labelWidth) * size;
      const half = width / 2 + 4;
      const top = y + radius + 5;
      const box = [x - half, top, x + half, top + size * 1.2];
      const hasRoom = wanted > 0 && taken.length < tuning.nameCount;
      const isFree = isFocus || (hasRoom && !taken.some((other) => box[0] < other[2] && other[0] < box[2] && box[1] < other[3] && other[1] < box[3]));
      const aim = isFree && hasRoom ? wanted : 0;
      if (aim > 0) taken.push(box);
      if (aim === 0 && node.labelOpacity === 0) continue;
      // The hovered name is a single one and changes its text: drawn directly
      const picture = isFocus ? null : this.pictureOf(node, text, graph3dPictureSize(size), look);
      if (!isFocus && !picture?.isCurrent) isFading = true; // its turn comes in a later frame
      if (!isFocus && !picture) continue;
      node.labelOpacity += (aim - node.labelOpacity) * (isFocus ? 1 : share);
      if (Math.abs(aim - node.labelOpacity) > 0.02) isFading = true;
      else node.labelOpacity = aim;
      if (node.labelOpacity <= 0.02) continue;
      this.isEmpty = false;
      context.globalAlpha = node.labelOpacity;
      if (isFocus) {
        this.write(context, text, x, top, size, look);
      } else {
        const stretch = size / picture.size;
        const { canvas: image, margin } = picture;
        context.drawImage(image, x - (image.width / 2) * stretch, top - margin * stretch, image.width * stretch, image.height * stretch);
      }
    }
    context.globalAlpha = 1;
    this.dropOldPictures(tuning.pictureCount);
    return isFading;
  }

  // The width of a text in font sizes
  measure(text) {
    this.context.font = `${GRAPH3D_LABEL_MEASURE_SIZE}px ${GRAPH3D_LABEL_FONT}`;
    return this.context.measureText(text).width / GRAPH3D_LABEL_MEASURE_SIZE;
  }

  // Write a text centered on x, under top. look: { textColor, background }
  write(context, text, x, top, size, look) {
    context.font = `${size}px ${GRAPH3D_LABEL_FONT}`;
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    // A rim in the background's color keeps the name readable over links
    context.lineWidth = GRAPH3D_LABEL_RIM;
    context.strokeStyle = look.background;
    context.strokeText(text, x, top);
    context.fillStyle = look.textColor;
    context.fillText(text, x, top);
  }

  /* The picture of a dot's name. When this frame has already drawn its share
     of new ones, the old picture (isCurrent false), or null without one. */
  pictureOf(node, text, size, look) {
    const old = this.pictures.get(node);
    const state = [text, size, look.textColor, look.background].join("\n");
    let picture = old;
    if (old?.state !== state && this.newPictureCount < GRAPH3D_LABEL_NEW_PER_FRAME) {
      this.newPictureCount += 1;
      picture = this.drawPicture(old?.canvas ?? document.createElement("canvas"), text, size, node.labelWidth, look);
      picture.state = state;
    }
    if (!picture) return null;
    picture.isCurrent = picture.state === state;
    picture.frameNumber = this.frameNumber;
    this.pictures.delete(node); // so that it goes to the end
    this.pictures.set(node, picture);
    return picture;
  }

  /* Keep this many pictures. One used in this frame stays: after the number
     of names was set much lower, the ones too many still need theirs to fade out. */
  dropOldPictures(limit) {
    // A Map gives its entries in the order they were added: the longest unused first
    for (const [node, picture] of this.pictures) {
      if (this.pictures.size <= limit || picture.frameNumber === this.frameNumber) return;
      this.pictures.delete(node);
    }
  }

  // size: the font size, in pixels; margin: the room around the text, for its rim
  drawPicture(canvas, text, size, widthInSizes, look) {
    const margin = GRAPH3D_LABEL_RIM + 1;
    canvas.width = Math.ceil(widthInSizes * size) + 2 * margin; // this also clears it
    canvas.height = Math.ceil(size * 1.4) + 2 * margin; // 1.4: letters that go under the line, and emoji
    this.write(canvas.getContext("2d"), text, canvas.width / 2, margin, size, look);
    return { canvas, size, margin };
  }

  textOf(node, isWhole) {
    const text = node.getDisplayText();
    return isWhole ? text : graph3dShortName(text, this.nameLength);
  }

  /* The dots that want a name or still show one, nearest first. As in the
     2D graph, a name appears only when one zooms in: as its dot grows on
     screen, at the same size as there (textAlpha, 1.15.1 app.js), moved by
     the Text fade slider. The hovered dot always has its name. */
  findCandidates(nodes, places, renderer, look) {
    const { camera } = renderer;
    const { target, distance } = camera.now;
    const { right, up, back, focal, width, height } = camera;
    const focus = renderer.getHighlightNode();
    const near = Math.max(distance * 0.02, 1);
    // The depth where a name starts to show: farther dots are skipped without more math
    const farthest = focal * Math.pow(2, 1 - renderer.fTextShowMult);
    const found = [];
    for (const node of nodes) {
      const at = node.index * 4;
      const dx = places[at] - target[0];
      const dy = places[at + 1] - target[1];
      const dz = places[at + 2] - target[2];
      const depth = distance - (dx * back[0] + dy * back[1] + dz * back[2]);
      const isLit = look.isLit(node);
      const isWanted = depth > near && (depth < farthest || node === focus);
      if (!isWanted && node.labelOpacity === 0) continue;
      const scale = focal / Math.max(depth, near);
      const x = width / 2 + (dx * right[0] + dy * right[1] + dz * right[2]) * scale;
      const y = height / 2 - (dx * up[0] + dy * up[1] + dz * up[2]) * scale;
      const isOutside = x < -100 || y < -100 || x > width + 100 || y > height + 100;
      let wanted = Math.max(0, Math.min(1, Math.log2(scale) + 1 - renderer.fTextShowMult));
      if (node === focus) wanted = 1;
      else if (!isLit) wanted *= 1 - look.fade * (1 - renderer.tuning.unlitStrength);
      if (!isWanted || isOutside) wanted = 0;
      if (isOutside) {
        node.labelOpacity = 0;
        continue;
      }
      // One already shown goes before a slightly nearer one, so names do not swap places while turning
      const order = node === focus ? -1 : depth * (node.labelOpacity > 0 ? 0.8 : 1) * (isLit ? 0.1 : 1);
      found.push({ node, x, y, scale, radius: places[at + 3] * renderer.nodeScale * scale, wanted, order });
    }
    return found.sort((first, second) => first.order - second.order);
  }
}

/* Mouse and touch on the 3D graph. Drag an empty spot to turn, with the
   right or middle button, Shift or Ctrl to move; wheel to zoom towards the
   pointer; drag a dot to pull it; click a dot to open it, Shift + click to
   fly to it; double-click an empty spot to see everything. One finger turns,
   two move and zoom. */
class Graph3dPointer {
  constructor(renderer, canvas) {
    this.renderer = renderer;
    this.canvas = canvas;
    this.lastEvent = null; // the last mouse position over the canvas, or null
    this.press = null; // the button held: { mode, node, button, x, y, time, hasMoved, speed }
    this.touches = new Map(); // pointer id -> its last event
    const listen = (name, handler, options) => canvas.addEventListener(name, handler, options);
    // As in Obsidian's renderer: a press must not take the focus, or the arrow keys stop working
    listen("mousedown", (event) => event.preventDefault());
    listen("pointerdown", (event) => this.onDown(event));
    listen("pointermove", (event) => this.onMove(event));
    listen("pointerup", (event) => this.onUp(event));
    listen("pointercancel", (event) => this.onCancel(event));
    listen("pointerleave", () => this.onLeave());
    listen("wheel", (event) => this.onWheel(event), { passive: false });
    listen("contextmenu", (event) => this.onMenu(event));
    listen("dblclick", (event) => {
      if (!this.nodeAt(event)) renderer.fit();
    });
  }

  // Whether the pointer is busy with something else than pointing at dots
  get isMoving() {
    return this.press !== null && this.press.hasMoved;
  }

  nodeAt(event) {
    return this.renderer.pick(...this.pixelOf(event));
  }

  /* The canvas pixel an event is over. Not from offsetX: on a scaled display
     Electron (Obsidian 1.15.1, scale 1.75) divided it by the scale for a
     simulated PointerEvent, though not for a MouseEvent. */
  pixelOf(event) {
    const box = this.canvas.getBoundingClientRect();
    const { pixelRatio } = this.renderer;
    return [(event.clientX - box.x) * pixelRatio, (event.clientY - box.y) * pixelRatio];
  }

  onDown(event) {
    this.renderer.stopFollowing();
    this.canvas.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") {
      this.touches.set(event.pointerId, event);
      if (this.touches.size > 1) {
        this.endHold();
        this.press = null;
        return;
      }
    }
    const node = this.nodeAt(event);
    const isMove = event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey;
    let mode = isMove ? "pan" : "turn";
    if (node) mode = event.button === 0 && !event.shiftKey ? "hold" : "none";
    this.press = { mode, node, button: event.button, x: event.clientX, y: event.clientY, time: event.timeStamp, hasMoved: false, speed: null };
    this.renderer.camera.spin = [0, 0];
  }

  onMove(event) {
    if (event.pointerType === "touch") {
      if (this.touches.size > 1) this.pinch(event);
      if (this.touches.has(event.pointerId)) this.touches.set(event.pointerId, event);
    } else {
      this.lastEvent = event;
      this.renderer.changed();
    }
    const { press } = this;
    if (!press || this.touches.size > 1) return;
    const x = event.clientX - press.x;
    const y = event.clientY - press.y;
    if (!press.hasMoved && Math.hypot(x, y) < GRAPH3D_CLICK_SLOP_PX) return;
    if (!press.hasMoved) this.setGrabbing(true);
    press.hasMoved = true;
    this.drag(event, press, x, y, Math.max(1, event.timeStamp - press.time));
    Object.assign(press, { x: event.clientX, y: event.clientY, time: event.timeStamp });
  }

  drag(event, press, x, y, ms) {
    const { renderer } = this;
    const { camera, pixelRatio, tuning } = renderer;
    if (press.mode === "turn") {
      const turnPerPx = GRAPH3D_TURN_PER_PX * tuning.turnSpeed;
      const turn = [-x * turnPerPx, y * turnPerPx];
      camera.turn(...turn);
      // The speed over the last moves, for the glide after the button is let go
      camera.spin = [0, 0];
      press.speed = (press.speed ?? [0, 0]).map((speed, axis) => speed * 0.6 + (turn[axis] / ms) * 0.4);
    } else if (press.mode === "pan") {
      camera.pan(x * pixelRatio, y * pixelRatio);
    } else if (press.mode === "hold") {
      renderer.holdNode(press.node, ...this.pixelOf(event));
    }
    renderer.changed();
  }

  // Two fingers: their middle moves the graph, their distance zooms it
  pinch(event) {
    const before = [...this.touches.values()].slice(0, 2);
    const after = before.map((touch) => (touch.pointerId === event.pointerId ? event : touch));
    const middle = (pair) => [(pair[0].clientX + pair[1].clientX) / 2, (pair[0].clientY + pair[1].clientY) / 2];
    const gap = (pair) => Math.max(10, Math.hypot(pair[0].clientX - pair[1].clientX, pair[0].clientY - pair[1].clientY));
    const { camera, pixelRatio } = this.renderer;
    const [oldX, oldY] = middle(before);
    const [newX, newY] = middle(after);
    camera.pan((newX - oldX) * pixelRatio, (newY - oldY) * pixelRatio);
    camera.zoom(gap(before) / gap(after));
    this.renderer.changed();
  }

  onUp(event) {
    this.touches.delete(event.pointerId);
    const { press, renderer } = this;
    this.press = null;
    if (!press) return;
    this.setGrabbing(false);
    if (press.hasMoved) {
      const hasStopped = event.timeStamp - press.time > 80; // held still before letting go: no glide
      if (press.mode === "turn" && press.speed && !hasStopped) renderer.camera.spin = press.speed;
      if (press.mode === "hold") renderer.releaseNode();
      renderer.changed();
      return;
    }
    // Middle click opens in a new tab, which the engine reads from the event
    if (!press.node || press.button > 1) return;
    if (event.shiftKey) renderer.flyTo(press.node);
    else renderer.onNodeClick?.(event, press.node.id, press.node.type);
  }

  onCancel(event) {
    this.touches.delete(event.pointerId);
    this.endHold();
    this.dropPress();
  }

  // Forget the button held; what it does until it is let go does not count
  dropPress() {
    this.press = null;
    this.setGrabbing(false);
  }

  onLeave() {
    this.lastEvent = null;
    this.renderer.changed();
  }

  endHold() {
    if (this.press?.mode === "hold" && this.press.hasMoved) this.renderer.releaseNode();
  }

  onWheel(event) {
    event.preventDefault();
    this.renderer.stopFollowing();
    const { renderer } = this;
    const unit = { 1: GRAPH3D_WHEEL_LINE_PX, 2: GRAPH3D_WHEEL_PAGE_PX }[event.deltaMode] ?? 1;
    const notches = (event.deltaY * unit) / 120;
    const factor = Math.pow(GRAPH3D_ZOOM_PER_NOTCH, notches * renderer.tuning.zoomSpeed);
    const [x, y] = this.pixelOf(event);
    // Towards the dot under the pointer, at its own depth; else towards the plane of the target
    const node = renderer.pick(x, y);
    renderer.camera.zoom(factor, node ? renderer.placeOf(node) : renderer.camera.unproject(x, y));
    renderer.changed();
  }

  // Linux and macOS send this on the press, Windows after it; on an empty spot the right button moves the graph
  onMenu(event) {
    event.preventDefault();
    const node = this.nodeAt(event);
    if (!node || this.isMoving) return;
    this.press = null;
    this.renderer.onNodeRightClick?.(event, node.id, node.type);
  }

  setGrabbing(isGrabbing) {
    this.canvas.style.cursor = isGrabbing ? "grabbing" : "";
  }
}

// The colors of the graph, by the CSS class Obsidian's themes give each (1.15.1 app.css: .graph-view.color-fill)
const GRAPH3D_COLOR_CLASSES = {
  fill: "color-fill",
  fillFocused: "color-fill-focused",
  fillTag: "color-fill-tag",
  fillUnresolved: "color-fill-unresolved",
  fillAttachment: "color-fill-attachment",
  arrow: "color-arrow",
  circle: "color-circle",
  line: "color-line",
  text: "color-text",
  fillHighlight: "color-fill-highlight",
  lineHighlight: "color-line-highlight",
};

// A function (CSS color, opacity) that gives the color as { a, rgb }; one canvas for many colors
function graphColorReader() {
  const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  // The canvas turns any CSS color into bytes: rgb(), color(srgb ...), names
  return (color, opacity) => {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = "transparent"; // an empty or unknown color leaves fillStyle as it was
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = probe.getImageData(0, 0, 1, 1).data;
    return { a: (alpha / 255) * opacity, rgb: (red << 16) | (green << 8) | blue };
  };
}

// The theme's graph colors inside an element, by the names of GRAPH3D_COLOR_CLASSES; read: graphColorReader()
function readGraphThemeColors(parentEl, read) {
  const colors = {};
  for (const [name, cls] of Object.entries(GRAPH3D_COLOR_CLASSES)) {
    const probeEl = parentEl.createDiv({ cls: `graph-view ${cls}` });
    const style = parentEl.win.getComputedStyle(probeEl);
    const opacity = Number.parseFloat(style.opacity);
    colors[name] = read(style.color, Number.isNaN(opacity) ? 1 : opacity);
    probeEl.remove();
  }
  return colors;
}

// Write a color as three bytes into looks; a see-through one is mixed with the background, since dots are drawn solid
function writeSolidColor(looks, at, { a, rgb }, background) {
  const mixed = (shift) => ((rgb >> shift) & 255) * a + ((background >> shift) & 255) * (1 - a);
  looks[at] = mixed(16);
  looks[at + 1] = mixed(8);
  looks[at + 2] = mixed(0);
}

/* The renderer Obsidian's GraphEngine draws through. Fields and methods up
   to destroy() have the names and meaning of its own renderer (1.15.1
   app.js); GraphFileTypesTab uses the same ones. */
class Graph3dRenderer {
  // tuning: Graph3dViews.tuning, which changes in place; changed() after that shows it
  constructor(containerEl, tuning) {
    this.containerEl = containerEl;
    this.tuning = tuning;
    this.isGraph3d = true;
    this.nodes = [];
    this.links = [];
    this.nodeLookup = Object.create(null); // id -> node
    this.colors = {};
    this.background = 0; // 0xrrggbb
    this.keyboardActions = {}; // set by the engine while a key is down
    this.targetScale = 1; // the 2D zoom, which the engine watches; the 3D graph never changes it
    this.nodeScale = 1;
    this.fNodeSizeMult = 1;
    this.fLineSizeMult = 1;
    this.fTextShowMult = 0;
    this.fShowArrow = false;
    this.dragNode = null;
    this.highlightNode = null;
    this.onNodeClick = null;
    this.onNodeRightClick = null;
    this.onNodeHover = null;
    this.onNodeUnhover = null;
    this.destroyed = false;

    this.places = new Float32Array(0); // 4 per dot: where it is drawn, and its radius
    this.goals = null; // 3 per dot: where the layout last put it
    this.looks = new Uint8Array(0); // 4 per dot: color, and how lit it is, 0 to 255
    this.generation = 0; // number of the last graph sent to the layout
    this.sentNodes = new Map(); // generation -> its nodes, in the order sent; dropped once a newer one answers
    this.haveLinksChanged = true;
    this.haveLooksChanged = true;
    this.havePlacesChanged = true;
    this.painterNeedsPlaces = false; // places or sizes changed since the graphics card got them
    this.litNodes = null; // lit from the file list
    this.focusNode = null; // the dot the fade is about; stays while it fades out
    this.litSet = null; // every lit dot, or null for all
    this.litAbout = null; // the dot or file list set litSet was made for; null: make it again
    this.fade = 0; // 0: all dots clear, 1: only the lit ones
    this.litShare = 1; // part of the way to lit or not lit a dot goes in this frame
    this.isWaiting = true; // nothing is shown until the layout's first answer (show)
    this.isFollowing = true; // the camera keeps the whole graph in view until it is used
    this.bounds = { center: [0, 0, 0], radius: 1000 };
    this.boundsAge = Infinity; // frames with moving dots since they were measured
    this.hasBeenSeen = false; // the camera has gone to the graph once
    this.frame = null; // { win, id } of the frame asked for
    this.lastTime = 0;

    this.camera = new Graph3dCamera();
    this.painter = null;
    this.worker = null;
    this.pointer = null;
    this.resizeObserver = null;
    try {
      this.start();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  start() {
    const { containerEl } = this;
    this.buildCanvases();
    this.startWorker();
    this.pointer = new Graph3dPointer(this, this.canvas);
    this.testCSS();
    // Also fires when a hidden tab is shown again, and in a popout window
    this.resizeObserver = new (windowOf(containerEl).ResizeObserver)(() => this.onResize());
    this.resizeObserver.observe(containerEl);
    this.onResize();
  }

  buildCanvases() {
    const { containerEl } = this;
    Object.assign(containerEl.style, { padding: "0", overflow: "hidden", position: "relative" });
    this.canvas = containerEl.createEl("canvas", { cls: `graph-3d-canvas ${GRAPH3D_WAITING_CLASS}` });
    this.labelCanvas = containerEl.createEl("canvas", { cls: `graph-3d-canvas graph-3d-labels ${GRAPH3D_WAITING_CLASS}` });
    this.labels = new Graph3dLabels(this.labelCanvas);
    this.painter = new Graph3dPainter(this.canvas);
    this.px = this.painter; // Obsidian's view menu asks for px before it offers a screenshot
    // The system can take the graphics card away (sleep, driver restart) and give it back empty
    this.canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    this.canvas.addEventListener("webglcontextrestored", () => {
      if (this.destroyed) return;
      this.painter.buildPrograms();
      this.painter.reserveDots(this.nodes.length);
      this.haveLinksChanged = true;
      this.haveLooksChanged = true;
      this.havePlacesChanged = true;
      this.changed();
    });
  }

  startWorker() {
    const source = `"use strict";(${graph3dWorker.toString()})(self);`;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    this.worker = new Worker(url, { name: "3D graph layout" });
    URL.revokeObjectURL(url);
    this.worker.onmessage = ({ data }) => this.takePositions(data);
    this.worker.onerror = (event) => {
      console.error("3D graph: the layout stopped", event.message);
      this.show(); // the dots where they start, rather than nothing
    };
  }

  // ---- What the engine calls ----

  // The engine's graph: { nodes: { id: { type, links, color? } }, weights? }
  setData({ nodes: wanted, weights }) {
    if (this.destroyed) return; // a time-lapse goes on for a moment after its tab closed
    const hasNewShape = this.hasNewShape(wanted);
    if (hasNewShape) this.rebuild(wanted);
    for (const node of this.nodes) {
      const { type, color } = wanted[node.id];
      node.type = type;
      node.color = color || null;
      node.weight = weights ? weights[node.id] ?? 0 : node.linkCount;
    }
    if (hasNewShape) this.sendGraph();
    this.restyle();
  }

  // Whether dots or links differ from the ones shown; colors alone need no new layout
  hasNewShape(wanted) {
    const ids = Object.keys(wanted);
    if (ids.length !== this.nodes.length) return true;
    return ids.some((id) => {
      const node = this.nodeLookup[id];
      if (!node) return true;
      const targets = Object.keys(wanted[id].links).filter((target) => target !== id && Object.hasOwn(wanted, target));
      return targets.length !== Object.keys(node.forward).length || targets.some((target) => !node.forward[target]);
    });
  }

  rebuild(wanted) {
    const before = this.nodeLookup;
    this.nodeLookup = Object.create(null);
    this.nodes = Object.keys(wanted).map((id) => {
      const node = before[id] ?? new Graph3dNode(this, id, wanted[id].type);
      node.forward = Object.create(null);
      node.reverse = Object.create(null);
      this.nodeLookup[id] = node;
      return node;
    });
    this.links = [];
    for (const source of this.nodes) {
      for (const id of Object.keys(wanted[source.id].links)) {
        const target = this.nodeLookup[id];
        if (!target || target === source) continue;
        const link = { source, target };
        source.forward[id] = link;
        target.reverse[source.id] = link;
        this.links.push(link);
      }
    }
    for (const node of this.nodes) node.linkCount = node.getRelated().length;
    // A dot that is gone cannot stay held, hovered or lit
    const isThere = (node) => node && this.nodeLookup[node.id] === node;
    if (this.dragNode && !isThere(this.dragNode)) this.releaseNode();
    if (this.highlightNode && !isThere(this.highlightNode)) this.setHovered(null);
    if (!isThere(this.focusNode)) this.focusNode = null;
    // Nor pressed: its old number now belongs to another dot
    const { pointer } = this;
    if (pointer.press?.node && !isThere(pointer.press.node)) pointer.dropPress();
    this.litAbout = null; // a lit dot can have other neighbours now
  }

  /* Give every dot its place in the arrays and start the layout on the new
     graph. A dot that was there keeps its place; a new one starts beside the
     dots it is linked to. */
  sendGraph() {
    const { nodes, places: oldPlaces, goals: oldGoals } = this;
    const count = nodes.length;
    const rows = Math.max(1, Math.ceil(count / GRAPH3D_TEXTURE_WIDTH));
    const places = new Float32Array(rows * GRAPH3D_TEXTURE_WIDTH * 4);
    const previous = new Int32Array(count);
    const starts = new Float32Array(count * 3);
    const oldIndexes = new Map(nodes.map((node) => [node, node.index]));
    const crowd = 90 * Math.cbrt(count) + 100; // radius of the ball new dots start in
    nodes.forEach((node, index) => {
      const old = oldIndexes.get(node);
      previous[index] = old;
      let start = null;
      if (old >= 0) start = oldPlaces.subarray(old * 4, old * 4 + 3);
      else start = this.startOf(node, oldIndexes, oldPlaces) ?? randomInBall(crowd);
      places.set(start, index * 4);
      starts.set(start, index * 3);
    });
    nodes.forEach((node, index) => {
      node.index = index;
    });
    this.places = places;
    // The layout's last word on the dots that stay, until its next one
    this.goals = new Float32Array(starts);
    if (oldGoals) {
      previous.forEach((old, index) => {
        if (old >= 0) this.goals.set(oldGoals.subarray(old * 3, old * 3 + 3), index * 3);
      });
    }
    this.looks = new Uint8Array(rows * GRAPH3D_TEXTURE_WIDTH * 4);
    this.generation += 1;
    this.painter.reserveDots(count);
    this.haveLinksChanged = true;
    this.havePlacesChanged = true;
    this.boundsAge = Infinity;
    const links = this.pairsOf(this.links);
    this.worker.postMessage({ type: "graph", generation: this.generation, previous, starts, links });
    this.sentNodes.set(this.generation, nodes);
    if (this.dragNode) this.sendHold(); // a new graph makes the layout let go of it
  }

  // Beside the dots it is linked to and that have a place already; null when there is none
  startOf(node, oldIndexes, oldPlaces) {
    const middle = [0, 0, 0];
    let found = 0;
    for (const id of node.getRelated()) {
      const old = oldIndexes.get(this.nodeLookup[id]);
      if (old < 0) continue;
      found += 1;
      for (let axis = 0; axis < 3; axis++) middle[axis] += oldPlaces[old * 4 + axis];
    }
    if (found === 0) return null;
    const aside = randomInBall(120);
    return middle.map((sum, axis) => sum / found + aside[axis]);
  }

  // Links as pairs of dot numbers, one after another
  pairsOf(links) {
    const pairs = new Uint32Array(links.length * 2);
    links.forEach(({ source, target }, at) => {
      pairs[at * 2] = source.index;
      pairs[at * 2 + 1] = target.index;
    });
    return pairs;
  }

  setRenderOptions({ nodeSizeMultiplier, lineSizeMultiplier, showArrow, textFadeMultiplier }) {
    if (typeof nodeSizeMultiplier === "number") this.fNodeSizeMult = nodeSizeMultiplier;
    if (typeof lineSizeMultiplier === "number") this.fLineSizeMult = lineSizeMultiplier;
    if (typeof textFadeMultiplier === "number") this.fTextShowMult = textFadeMultiplier;
    if (typeof showArrow === "boolean") this.fShowArrow = showArrow;
    this.restyle();
  }

  setForces(forces) {
    this.worker.postMessage({ type: "forces", forces });
  }

  getHighlightNode() {
    return this.dragNode || this.highlightNode;
  }

  // The engine sets the saved 2D zoom through this; the 3D camera has its own
  zoomTo() {}

  // The local graph calls this when it changes file
  resetPan() {
    this.fit();
  }

  changed() {
    if (this.destroyed || this.camera.width <= 1) return;
    const win = windowOf(this.containerEl);
    if (this.frame?.win === win) return;
    // Asked from the window the tab was in before; if that one is closed, the frame never comes
    this.frame?.win.cancelAnimationFrame(this.frame.id);
    this.frame = { win, id: win.requestAnimationFrame((time) => this.onFrame(time)) };
  }

  onResize() {
    const { containerEl, camera } = this;
    const { clientWidth, clientHeight } = containerEl;
    this.pixelRatio = Math.min(windowOf(containerEl).devicePixelRatio || 1, GRAPH3D_MAX_PIXEL_RATIO);
    const width = Math.round(clientWidth * this.pixelRatio);
    const height = Math.round(clientHeight * this.pixelRatio);
    camera.resize(Math.max(1, width), Math.max(1, height));
    if (width === 0 || height === 0) return; // the tab is behind another one
    for (const canvas of [this.canvas, this.labelCanvas]) {
      // Setting a canvas's size clears it, also to the same size
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    this.draw(performance.now()); // in this frame, or the cleared canvas would flash
    this.changed();
  }

  // Read the theme's colors again (the engine calls it on "css-change")
  testCSS() {
    const read = graphColorReader();
    Object.assign(this.colors, readGraphThemeColors(document.body, read));
    this.background = graphBackgroundOf(this.containerEl, read);
    this.restyle();
  }

  // For "Copy screenshot": the graph and its names on one canvas
  getTransparentScreenshot() {
    this.draw(performance.now());
    const picture = document.createElement("canvas");
    picture.width = this.canvas.width;
    picture.height = this.canvas.height;
    const context = picture.getContext("2d");
    context.drawImage(this.canvas, 0, 0);
    context.drawImage(this.labelCanvas, 0, 0);
    return picture;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.frame?.win.cancelAnimationFrame(this.frame.id);
    this.frame = null;
    // The last three are missing when the constructor failed half-way
    this.resizeObserver?.disconnect();
    this.worker?.terminate();
    this.painter?.destroy();
    this.px = null;
  }

  // ---- What our own classes call ----

  // Colors or sizes changed: send them again in the next frame
  restyle() {
    this.haveLooksChanged = true;
    this.changed();
  }

  // Light these dots from the file list (GraphFileTypesTab.light); null ends it
  setLitNodes(litNodes) {
    this.litNodes = litNodes;
    this.restyle();
  }

  placeOf(node) {
    return [...this.places.subarray(node.index * 4, node.index * 4 + 3)];
  }

  // Show the whole graph, and keep it in view while the layout still moves
  fit() {
    this.isFollowing = true;
    this.boundsAge = Infinity;
    this.changed();
  }

  // The camera was used by hand: it is not moved on its own any more
  stopFollowing() {
    this.isFollowing = false;
  }

  // Bring a dot and its neighbours to the middle
  flyTo(node) {
    this.stopFollowing();
    const place = this.placeOf(node);
    let reach = 250;
    for (const id of node.getRelated()) {
      const other = this.placeOf(this.nodeLookup[id]);
      reach = Math.max(reach, Math.hypot(other[0] - place[0], other[1] - place[1], other[2] - place[2]));
    }
    // A hub's neighbours can be all over the graph: stay near enough to read names
    this.camera.lookAt(place, Math.min(reach, 900) * 2.2);
    this.changed();
  }

  // The nearest dot under a pixel, or null
  pick(x, y) {
    if (this.isWaiting) return null;
    const { places, camera, nodeScale } = this;
    const slack = GRAPH3D_PICK_SLACK_PX * this.pixelRatio;
    let best = null;
    let bestDepth = Infinity;
    for (const node of this.nodes) {
      const at = node.index * 4;
      const [dotX, dotY, depth] = camera.project(places[at], places[at + 1], places[at + 2]);
      if (depth <= 1 || depth >= bestDepth) continue;
      const radius = (places[at + 3] * nodeScale * camera.focal) / depth;
      if (Math.hypot(dotX - x, dotY - y) > Math.max(radius + 2, slack)) continue;
      best = node;
      bestDepth = depth;
    }
    return best;
  }

  // Pull a dot to a pixel, at the depth it has
  holdNode(node, x, y) {
    const [, , depth] = this.camera.project(...this.placeOf(node));
    const place = this.camera.unproject(x, y, depth);
    this.dragNode = node;
    this.places.set(place, node.index * 4);
    this.goals.set(place, node.index * 3);
    this.havePlacesChanged = true;
    this.sendHold();
  }

  // Tell the layout which dot is held, and where
  sendHold() {
    const [x, y, z] = this.placeOf(this.dragNode);
    this.worker.postMessage({ type: "hold", held: { index: this.dragNode.index, x, y, z } });
  }

  releaseNode() {
    this.dragNode = null;
    this.worker.postMessage({ type: "hold", held: null });
    this.changed();
  }

  // ---- Frames ----

  // The layout's next step
  takePositions({ generation, positions }) {
    // The layout answers in order: nothing older than this comes any more
    for (const sent of this.sentNodes.keys()) {
      if (sent < generation) this.sentNodes.delete(sent);
    }
    if (generation === this.generation) {
      const old = this.goals;
      this.goals = positions;
      if (old?.length === positions.length) this.worker.postMessage({ type: "buffer", positions: old }, [old.buffer]);
    } else {
      this.takeLatePositions(this.sentNodes.get(generation), positions);
    }
    if (this.dragNode) this.goals.set(this.placeOf(this.dragNode), this.dragNode.index * 3);
    this.havePlacesChanged = true;
    this.show();
    this.changed();
  }

  /* The first picture (2026-12-30: "they launch zoomed in, it gets
     stuck and then it spreads out"). Until the layout's first answer the dots
     sit in the small ball they start in, a third of the graph's size. So the
     canvases stay invisible until then, and fade in with the dots in place
     and the camera on the whole graph (followDots). */
  show() {
    if (!this.isWaiting) return;
    this.isWaiting = false;
    this.isFollowing = true; // a wheel or a key on the empty tab does not count
    this.havePlacesChanged = true;
    this.glideDots(Infinity); // all the way at once
    this.boundsAge = Infinity;
    for (const canvas of [this.canvas, this.labelCanvas]) canvas.classList.remove(GRAPH3D_WAITING_CLASS);
  }

  /* A step made before the layout got the newest graph, for the dots that
     are still there. In a time-lapse, where links are added faster than
     a step is made, every step comes late. */
  takeLatePositions(sentNodes, positions) {
    sentNodes.forEach((node, sentIndex) => {
      if (this.nodeLookup[node.id] !== node) return;
      this.goals.set(positions.subarray(sentIndex * 3, sentIndex * 3 + 3), node.index * 3);
    });
  }

  onFrame(time) {
    this.frame = null;
    if (this.destroyed) return;
    if (this.draw(time)) this.changed();
    else this.lastTime = 0;
  }

  // Draw one frame; true while something still moves
  draw(time) {
    if (this.destroyed || this.camera.width <= 1) return false;
    // After a rest, or a long stop, go on as if one frame had passed
    const ms = this.lastTime === 0 ? 16 : Math.max(1, Math.min(50, time - this.lastTime));
    this.lastTime = time;
    const areKeysDown = this.applyKeys(ms);
    const areDotsMoving = this.glideDots(ms);
    this.followDots();
    const isCameraMoving = this.camera.advance(ms);
    this.nodeScale = Math.sqrt(1 / Math.max(1 / 128, Math.min(8, this.camera.scale))); // Obsidian's: dots shrink slower than the graph
    this.updateHover();
    const isFading = this.updateFocus(ms);
    this.sendChanges();
    this.painter.draw({
      camera: this.camera,
      sizeScale: this.nodeScale,
      fade: this.fade,
      focus: this.focusNode?.index ?? -1,
      haze: [this.camera.now.distance - this.bounds.radius, this.camera.now.distance + this.bounds.radius * 1.3],
      background: this.background,
      colors: this.colors,
      lineWidth: this.fLineSizeMult * this.pixelRatio,
      hasArrows: this.fShowArrow,
      tuning: this.tuning,
    });
    const areNamesFading = !this.isWaiting && this.drawLabels(ms);
    return areKeysDown || areDotsMoving || isCameraMoving || isFading || areNamesFading || this.haveLooksChanged;
  }

  drawLabels(ms) {
    const { litSet } = this;
    const { text } = this.colors;
    const css = (rgb) => `#${rgb.toString(16).padStart(6, "0")}`;
    return this.labels.draw(this.nodes, this.places, this, {
      ms,
      textColor: css(text.rgb),
      background: css(this.background),
      fade: this.fade,
      isLit: (node) => litSet !== null && litSet.has(node),
    });
  }

  // Arrow keys turn, + and - zoom, Shift makes both faster
  applyKeys(ms) {
    const { left, right, up, down, zoomin, zoomout, shift } = this.keyboardActions;
    const speed = (shift ? 3 : 1) * ms;
    const sideways = (right ? 1 : 0) - (left ? 1 : 0);
    const upwards = (up ? 1 : 0) - (down ? 1 : 0);
    const inwards = (zoomin ? 1 : 0) - (zoomout ? 1 : 0);
    if (sideways === 0 && upwards === 0 && inwards === 0) return false;
    this.stopFollowing();
    const turn = speed * GRAPH3D_TURN_PER_KEY_MS * this.tuning.turnSpeed;
    this.camera.turn(sideways * turn, upwards * turn);
    if (inwards !== 0) this.camera.zoom(Math.exp(-inwards * speed * GRAPH3D_ZOOM_PER_KEY_MS * this.tuning.zoomSpeed));
    return true;
  }

  // Move every dot part of the way to where the layout put it; false once all have arrived
  glideDots(ms) {
    const { places, goals } = this;
    if (!this.havePlacesChanged || !goals) return false;
    const share = glideShare(ms, 55);
    let farthest = 0;
    for (let from = 0, to = 0; from < goals.length; from += 3, to += 4) {
      for (let axis = 0; axis < 3; axis++) {
        const left = goals[from + axis] - places[to + axis];
        places[to + axis] += left * share;
        farthest = Math.max(farthest, Math.abs(left));
      }
    }
    this.boundsAge += 1;
    this.painterNeedsPlaces = true;
    this.havePlacesChanged = farthest > GRAPH3D_REST;
    return this.havePlacesChanged;
  }

  /* While dots move, measure the graph every few frames: the depth fade
     needs its size. While following, also keep all of it in view. */
  followDots() {
    const isFirst = this.boundsAge === Infinity;
    if (this.isWaiting || this.boundsAge < 12 || this.nodes.length === 0) return;
    this.bounds = graph3dBounds(this.places, this.nodes.length);
    this.boundsAge = 0;
    if (!this.isFollowing) return;
    this.camera.fit(this.bounds);
    if (isFirst && !this.hasBeenSeen) this.camera.jumpToGoal();
    this.hasBeenSeen = true;
  }

  // The dot under the pointer; also when the graph moves under a still pointer
  updateHover() {
    const { pointer } = this;
    if (this.dragNode) return;
    const event = pointer.isMoving ? null : pointer.lastEvent;
    this.setHovered(event && pointer.nodeAt(event), event);
  }

  setHovered(node, event) {
    if (node === this.highlightNode) return;
    if (this.highlightNode) this.onNodeUnhover?.();
    this.highlightNode = node;
    this.canvas.style.cursor = node ? "pointer" : "";
    if (node && event) this.onNodeHover?.(event, node.id, node.type);
  }

  /* What is lit: a hovered dot with its neighbours, else the dots lit from
     the file list, else all. The fade runs on after the pointer leaves, so
     the dot it was about is kept until then. From the file list it is slower,
     and going from one folder to the next, each dot fades on its own. */
  updateFocus(ms) {
    const focus = this.getHighlightNode();
    const isActive = focus !== null || this.litNodes !== null;
    if (isActive) {
      const about = focus ?? this.litNodes;
      if (about !== this.litAbout) {
        this.litAbout = about;
        this.focusNode = focus;
        this.litSet = focus ? new Set([focus, ...focus.getRelated().map((id) => this.nodeLookup[id])]) : this.litNodes;
        this.haveLooksChanged = true;
      }
    } else if (this.fade === 0 && this.litSet) {
      this.litAbout = null;
      this.litSet = null;
      this.focusNode = null;
      this.haveLooksChanged = true;
    }
    const aim = isActive ? 1 : 0;
    const isFromList = this.focusNode === null;
    // Before the fade starts, who is lit does not show yet
    this.litShare = isFromList && this.fade > 0 ? glideShare(ms, GRAPH_LIST_FADE_MS) : 1;
    this.fade += (aim - this.fade) * glideShare(ms, isFromList ? GRAPH_LIST_FADE_MS : 80);
    if (Math.abs(aim - this.fade) < 0.01) this.fade = aim;
    return this.fade !== aim || (!isActive && this.litSet !== null);
  }

  sendChanges() {
    if (this.haveLooksChanged) {
      this.haveLooksChanged = false;
      const { looks, places, litSet, litShare } = this;
      for (const node of this.nodes) {
        const at = node.index * 4;
        writeSolidColor(looks, at, node.getFillColor(), this.background);
        const aim = litSet?.has(node) ? 1 : 0;
        node.litLevel += (aim - node.litLevel) * litShare;
        if (Math.abs(aim - node.litLevel) < 0.01) node.litLevel = aim;
        else this.haveLooksChanged = true; // it goes on in the next frame
        looks[at + 3] = Math.round(node.litLevel * 255);
        places[at + 3] = node.getSize();
      }
      this.painterNeedsPlaces = true; // the sizes sit with the places
      if (this.nodes.length > 0) this.painter.sendLooks(looks);
    }
    if (this.painterNeedsPlaces && this.nodes.length > 0) this.painter.sendPlaces(this.places);
    this.painterNeedsPlaces = false;
    if (!this.haveLinksChanged) return;
    this.haveLinksChanged = false;
    this.painter.setLinks(this.pairsOf(this.links.filter(isGraphLinkDrawn)), this.pairsOf(this.links));
  }
}

/* Obsidian's graph view class and the field its engine sits in, or null when
   an update changed them. The classes are not exported, so one view is built
   to read its class and thrown away. type: "graph" or "localgraph". */
function coreGraphParts(app, type, leaf) {
  const create = app.viewRegistry?.viewByType?.[type];
  if (typeof create !== "function") return null; // the core Graph view plugin is off
  const sample = create(leaf);
  const engineField = type === "graph" ? "dataEngine" : "engine";
  const engine = sample[engineField];
  const isUsable =
    typeof sample.renderer?.destroy === "function" &&
    typeof engine?.render === "function" &&
    typeof engine.getOptions === "function" &&
    typeof engine.controlsEl?.querySelector === "function" &&
    sample.contentEl instanceof HTMLElement;
  sample.renderer?.destroy?.(); // stops the sample's worker
  /* A view puts its element in the tab as it is built (1.16.2: seen after a
     reload, an empty graph under the open one). A tab being opened is cleared
     by Obsidian, but prepareClasses uses one that is already open. */
  sample.containerEl?.remove?.();
  return isUsable ? { CoreView: sample.constructor, engineField } : null;
}

/* The 3D version of one of Obsidian's graph views. It is that view, with
   its engine built again on the 3D renderer. tuning: as in Graph3dRenderer. */
function graph3dViewClass({ CoreView, engineField }, type, tuning) {
  return class Graph3dView extends CoreView {
    constructor(leaf) {
      super(leaf);
      this.icon = GRAPH3D_ICON;
      const Engine = this[engineField].constructor;
      this.renderer.destroy();
      this.contentEl.empty();
      this.renderer = new Graph3dRenderer(this.contentEl, tuning);
      try {
        this.buildEngine(Engine);
      } catch (error) {
        this.renderer.destroy(); // Obsidian never gets this view, so it cannot close it
        throw error;
      }
    }

    buildEngine(Engine) {
      const engine = new Engine(this.app, this, this.renderer);
      this[engineField] = engine;
      if (type === "graph") this.keepSavedZoom(engine);
      renderOnceAtStart(engine, this.renderer);
      this.addButtons(engine.controlsEl);
    }

    /* The global graphs save their options in one place, the 2D zoom with
       them: the 3D graph hands back the zoom that is saved there. A local
       graph's options are its tab's own, so there is nothing to keep. */
    keepSavedZoom(engine) {
      const ownOptions = engine.getOptions;
      engine.getOptions = () => {
        const options = ownOptions.call(engine);
        const saved = this.app.internalPlugins.getPluginById("graph")?.instance?.options?.scale;
        if (typeof saved === "number") options.scale = saved;
        else delete options.scale;
        return options;
      };
    }

    addButtons(controlsEl) {
      const beforeEl = controlsEl.querySelector(".graph-control-section");
      const add = (icon, tip, onClick) => {
        const buttonEl = createDiv({ cls: "clickable-icon graph-controls-button graph-3d-button" });
        setIcon(buttonEl, icon);
        setTooltip(buttonEl, tip, { placement: "left" });
        buttonEl.addEventListener("click", onClick);
        controlsEl.insertBefore(buttonEl, beforeEl);
      };
      add("maximize", "Show the whole graph (double-click an empty spot)", () => this.renderer.fit());
      add("locate", "Fly to the open note (Shift + click flies to any dot)", () => {
        const file = this.app.workspace.getActiveFile();
        const node = file && this.renderer.nodeLookup[file.path];
        if (node) this.renderer.flyTo(node);
        else new Notice(file ? "The open note is not in this graph." : "No note is open.");
      });
    }

    getViewType() {
      return GRAPH3D_TYPES[type];
    }

    // Only the first letter gets small: a local graph's title holds the note's name
    getDisplayText() {
      const title = super.getDisplayText();
      return `3D ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
    }
  };
}

/* Shown instead of a 3D graph that cannot be built, or while the tweak is
   off. It keeps the tab's state, so the graph can come back in its place. */
class Graph3dMessageView extends ItemView {
  // isWaiting: true when turning the tweak on brings the graph
  constructor(leaf, viewType, message, isWaiting = false) {
    super(leaf);
    this.viewType = viewType;
    this.message = message;
    this.isWaiting = isWaiting;
    this.state = {};
    this.icon = GRAPH3D_ICON;
    // Obsidian's own constructor asked for the type before it was known (1.15.1 app.js)
    this.containerEl.setAttribute("data-type", viewType);
  }

  getState() {
    return this.state;
  }

  async setState(state) {
    this.state = state;
  }

  getViewType() {
    return this.viewType;
  }

  getDisplayText() {
    return "3D graph";
  }

  async onOpen() {
    this.contentEl.createDiv({ cls: "pane-empty", text: this.message });
  }
}

/* One set of options for all open global graphs, 2D and 3D (2026-12-26: a color group just added disappeared from graph.json).

   Obsidian's global graph reads the core plugin's options once, when its
   tab opens, and at every change writes all of its own over them (the
   view's onOptionsChange, 1.15.1 and 1.16.2 app.js). With two of them open,
   the one with older options undoes what was changed in the other; a 2D
   zoom is enough for that. So onOptionsChange of each open global graph is
   covered by save(): only what was changed in that tab goes into the shared
   options, and the other tabs load it at once.

   At every save, not when a tab becomes active: two graphs side by side are
   both on screen, and a tab saves without being active (its engine looks at
   the zoom every 2 s). A tab that has loaded something asks for a save of
   its own 100 ms later; it has changed nothing itself, so nothing is
   written. A change not saved yet stays when the tab loads the others.

   The zoom and which parts of the panel are open stay each tab's own. With
   one global graph open, Obsidian's own method does the saving. */
class SharedGraphOptions {
  constructor(app) {
    this.app = app;
    /* View -> { known, save }. known: its options when it last loaded or
       saved, so what differs from them was changed in that tab. */
    this.tabs = new Map();
  }

  // The core Graph view plugin, which holds the shared options and writes graph.json
  get core() {
    return this.app.internalPlugins?.getPluginById?.("graph")?.instance;
  }

  // Whether a view has every internal field this class uses
  static fits(view) {
    return (
      view?._loaded === true &&
      typeof view.onOptionsChange === "function" &&
      typeof view.dataEngine?.getOptions === "function" &&
      typeof view.dataEngine.setOptions === "function"
    );
  }

  start() {
    this.findGraphs();
    if (this.tabs.size < 2) return;
    // They saved without us until now: what was saved last counts
    for (const [view, tab] of this.tabs) tab.known = view.dataEngine.getOptions();
    this.loadInTabs();
  }

  stop() {
    for (const [view, tab] of this.tabs) {
      view.dataEngine.onOptionsChange?.run?.(); // a save still waiting is done now
      if (view.onOptionsChange === tab.save) delete view.onOptionsChange;
    }
    this.tabs.clear();
  }

  // Take up global graphs opened since the last look, let go of closed ones
  findGraphs() {
    for (const view of [...this.tabs.keys()]) {
      if (view._loaded) continue;
      delete view.onOptionsChange;
      this.tabs.delete(view);
    }
    const shared = this.core?.options;
    if (!shared || typeof this.core.saveOptions !== "function") return;
    for (const type of ["graph", GRAPH3D_TYPES.graph]) {
      for (const { view } of this.app.workspace.getLeavesOfType(type)) {
        if (this.tabs.has(view) || !SharedGraphOptions.fits(view)) continue;
        // It has just loaded the shared options; a difference is its own change (a bookmarked graph)
        const known = { ...view.dataEngine.getOptions(), ...shared };
        const save = () => this.save(view);
        this.tabs.set(view, { known, save });
        view.onOptionsChange = save; // covers the class's own method on this view only
      }
    }
  }

  // Called by a tab's engine when its options changed, or may have
  save(view) {
    if (!view._loaded) return; // as in Obsidian's own: a closed tab saves nothing
    this.findGraphs(); // before the shared options change, so a new tab is compared with what it loaded
    const { core } = this;
    const tab = this.tabs.get(view);
    const own = view.dataEngine.getOptions();
    if (this.tabs.size < 2) {
      Object.getPrototypeOf(view).onOptionsChange.call(view);
      tab.known = own;
      return;
    }
    const changed = changedGraphOptions(own, tab.known);
    if (changed.length === 0) return;
    core.options = mergedGraphOptions(own, changed, core.options);
    core.saveOptions();
    tab.known = own;
    this.loadInTabs();
  }

  // Give every tab the shared options it does not have yet
  loadInTabs() {
    const shared = this.core.options;
    for (const [view, tab] of this.tabs) {
      const { dataEngine } = view;
      const names = newGraphOptions(dataEngine.getOptions(), tab.known, shared);
      if (names.length === 0) continue;
      dataEngine.setOptions(Object.fromEntries(names.map((name) => [name, shared[name]])));
      // Read back: a slider rounds what it is given
      const loaded = dataEngine.getOptions();
      for (const name of names) tab.known[name] = loaded[name];
    }
  }
}

// What stays each tab's own: the zoom, and which parts of the panel are open
const isGraphTabOption = (name) => name === "scale" || name === "close" || name.startsWith("collapse-");

// Options are numbers, texts, switches, and the list of color groups
const isSameGraphOption = (first, second) => JSON.stringify(first) === JSON.stringify(second);

// The names of the options a tab changed since `known`
const changedGraphOptions = (own, known) => Object.keys(own).filter((name) => !isSameGraphOption(own[name], known[name]));

/* The shared options with a tab's changes in them. Only names the tab has,
   as when Obsidian saves: anything else in the old ones goes. */
function mergedGraphOptions(own, changed, shared) {
  const isOwn = (name) => changed.includes(name) || !Object.hasOwn(shared, name);
  return Object.fromEntries(Object.keys(own).map((name) => [name, isOwn(name) ? own[name] : shared[name]]));
}

// The names of the shared options a tab has to load: not its own kind, not equal, and not changed there meanwhile
function newGraphOptions(own, known, shared) {
  const changed = changedGraphOptions(own, known);
  return Object.keys(own).filter(
    (name) =>
      !isGraphTabOption(name) &&
      Object.hasOwn(shared, name) &&
      !isSameGraphOption(own[name], shared[name]) &&
      !changed.includes(name)
  );
}

// The 3D graph as a tweak: its view types, commands and ribbon icon
class Graph3dViews {
  constructor(plugin) {
    this.plugin = plugin;
    this.sharedOptions = new SharedGraphOptions(plugin.app);
    this.tuning = graph3dTuning(plugin.settings); // one object for good: every graph keeps a reference to it
    this.isOn = false;
    this.viewClasses = new Map(); // Obsidian's type -> our class, built at the first use
    this.layoutRef = null;
    this.idleId = null; // of the idle callback that prepares the classes
    this.ribbonEl = null; // its button in the ribbon, while there is one
    for (const type of Object.keys(GRAPH3D_TYPES)) {
      plugin.registerView(GRAPH3D_TYPES[type], (leaf) => this.createView(leaf, type));
    }
    plugin.pluginCommands.add("Opens the graph of the whole vault in three dimensions.", {
      id: "open-3d",
      name: "Open 3D graph",
      icon: GRAPH3D_ICON,
      checkCallback: (checking) => {
        if (!this.isOn) return false;
        if (!checking) this.open(false);
        return true;
      },
    });
    plugin.pluginCommands.add("Opens the graph around the active file in three dimensions.", {
      id: "open-3d-local",
      name: "Open local 3D graph",
      icon: GRAPH3D_ICON,
      checkCallback: (checking) => {
        const file = plugin.app.workspace.getActiveFile();
        if (!this.isOn || !file) return false;
        if (!checking) this.openLocal(file);
        return true;
      },
    });
  }

  createView(leaf, type) {
    // From the settings, not isOn: Obsidian restores the tabs before setEnabled() is called
    if (!this.plugin.settings.graph3d) {
      return new Graph3dMessageView(leaf, GRAPH3D_TYPES[type], "The 3D graph is turned off in Settings > 3D Graph.", true);
    }
    try {
      const ViewClass = this.viewClassOf(type, leaf);
      if (!ViewClass) return new Graph3dMessageView(leaf, GRAPH3D_TYPES[type], "The 3D graph needs the core Graph view plugin, in a version this plugin knows.");
      return new ViewClass(leaf);
    } catch (error) {
      console.error("3D graph: could not open", error);
      return new Graph3dMessageView(leaf, GRAPH3D_TYPES[type], `The 3D graph could not start: ${error.message}`);
    }
  }

  // Our class for one of Obsidian's types, or null without the core plugin; leaf: any, only to look at a sample
  viewClassOf(type, leaf) {
    if (!this.viewClasses.has(type)) {
      const parts = coreGraphParts(this.plugin.app, type, leaf);
      if (!parts) return null;
      this.viewClasses.set(type, graph3dViewClass(parts, type, this.tuning));
    }
    return this.viewClasses.get(type);
  }

  // Make the classes while nothing else runs: it takes 25 ms, which the first graph opened would wait for
  prepareClasses() {
    const leaf = this.plugin.app.workspace.getMostRecentLeaf?.();
    const type = Object.keys(GRAPH3D_TYPES).find((name) => !this.viewClasses.has(name));
    if (!leaf || !type) return;
    this.idleId = window.requestIdleCallback?.(() => {
      try {
        if (this.viewClassOf(type, leaf)) this.prepareClasses(); // the other one, in an idle moment of its own
      } catch (error) {
        console.error("3D graph: could not prepare", error); // opening a graph tries again, and says so in the tab
      }
    });
  }

  // Bring the open graphs in line with the settings of their look and speed
  applyTuning() {
    const wanted = graph3dTuning(this.plugin.settings);
    if (isSameTuning(wanted, this.tuning)) return;
    Object.assign(this.tuning, wanted);
    const { workspace } = this.plugin.app;
    for (const leaf of Object.values(GRAPH3D_TYPES).flatMap((type) => workspace.getLeavesOfType(type))) {
      leaf.view.renderer?.changed(); // a tab with a message, or not opened yet, has no renderer
    }
  }

  wantsRibbonButton() {
    const { graph3d, graphRibbonButton } = this.plugin.settings;
    return graph3d && graphRibbonButton;
  }

  /* Called in onload, not later (2026-12-30: the button was last after
     every restart). At a start Obsidian waits for each plugin's onload, then
     loads the layout, and with it the saved order and hidden state of the
     ribbon, but only for the buttons that are there by then
     (initializeWithAdapter, leftRibbon.load, internal, 1.16.2 app.js). A
     button that is not wanted is added and taken out again: the ribbon keeps
     its entry, and so its saved place, for when it is turned on. */
  placeRibbonButton() {
    this.setRibbonButton(true);
    this.setRibbonButton(this.wantsRibbonButton());
  }

  /* Taking the button out of the page is not enough: the ribbon keeps a list
     of its buttons and puts them all back at its next change, so it is told
     too (removeRibbonAction, internal, 1.16.2 app.js). The list keeps the
     button's place, and a button added again under the same name takes it. */
  setRibbonButton(isShown) {
    if (isShown === (this.ribbonEl !== null)) return;
    if (isShown) {
      this.ribbonEl = this.plugin.addRibbonIcon(GRAPH3D_ICON, GRAPH3D_RIBBON_TITLE, (event) => this.open(Keymap.isModEvent(event)));
      return;
    }
    this.plugin.app.workspace.leftRibbon?.removeRibbonAction?.(`${this.plugin.manifest.id}:${GRAPH3D_RIBBON_TITLE}`);
    this.ribbonEl.remove();
    this.ribbonEl = null;
  }

  setEnabled(isOn) {
    if (isOn === this.isOn) return;
    const { workspace } = this.plugin.app;
    if (!isOn) {
      this.release();
      for (const viewType of Object.values(GRAPH3D_TYPES)) workspace.detachLeavesOfType(viewType);
      return;
    }
    this.isOn = true;
    this.layoutRef = workspace.on("layout-change", () => this.sharedOptions.findGraphs());
    this.sharedOptions.start();
    this.rebuildWaitingTabs();
    this.prepareClasses();
  }

  /* Undo everything but the 3D tabs. When the plugin unloads they are
     Obsidian's to handle (1.15.1 and 1.16.2 app.js): as the view types go,
     it closes each view, which destroys its renderer, and puts a placeholder
     with the same state in the tab; when the types are back, after an
     update, it builds the views again. When the user disabled the plugin, it
     closes the tabs. */
  release() {
    if (!this.isOn) return;
    this.isOn = false;
    window.cancelIdleCallback?.(this.idleId);
    this.setRibbonButton(false);
    this.plugin.app.workspace.offref(this.layoutRef);
    this.sharedOptions.stop();
  }

  // Tabs restored while the tweak was off show a message; now they can be graphs
  rebuildWaitingTabs() {
    const { workspace } = this.plugin.app;
    for (const leaf of Object.values(GRAPH3D_TYPES).flatMap((type) => workspace.getLeavesOfType(type))) {
      // rebuildView is internal (1.15.1 app.js); without it the message stays until the tab is opened again
      if (leaf.view.isWaiting) leaf.rebuildView?.();
    }
  }

  // where: false for the current tab, or what Keymap.isModEvent says
  async open(where) {
    await this.plugin.app.workspace.getLeaf(where).setViewState({ type: GRAPH3D_TYPES.graph, active: true, state: {} });
  }

  // Beside the note and following it, as Obsidian's "Open local graph" does
  async openLocal(file) {
    const { workspace } = this.plugin.app;
    const group = workspace.getMostRecentLeaf();
    await workspace.getLeaf("split", "vertical").setViewState({ type: GRAPH3D_TYPES.localgraph, active: true, group, state: { file: file.path } });
  }
}
