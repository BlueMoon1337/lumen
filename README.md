<img src="docs/icon.png" alt="Lumen icon" width="112">

# Lumen

Live presentation software for worship services and events, in the spirit of ProPresenter. It lets you build a song and scripture library, plan the service in a playlist, and run lyrics, backgrounds, messages and countdowns on an audience screen and a stage confidence monitor.

The interface deliberately mirrors ProPresenter 7's layout and terms, so teams switching over find things where they expect them.

![Show mode](docs/control.png)

![Edit mode](docs/edit.png)

| Audience output                | Stage display            |
| ------------------------------ | ------------------------ |
| ![Audience](docs/audience.png) | ![Stage](docs/stage.png) |

## Running it

Requires Node.js 20 or newer.

```sh
npm install
npm run dev          # operator UI at http://localhost:5173
```

**Settings → Startup** (desktop app) can open Lumen when you log in to the computer: a login item on macOS, a startup entry on Windows and Linux.

**Settings → Highlight Color** picks the color of selections, the open library or playlist and buttons that are on: ProPresenter's **Pink** (the default) or macOS's **Blue**. Menus highlight in it too. The library icons and the dot on a live library or playlist item are lime with pink and orange with blue; the playlist icons are deep blue with pink and red with blue.

Click **Audience** or **Stage** in the toolbar to open the output windows. In Chrome or Edge, open **Screens → Configure Screens…** (More menu, or right-click Audience) and press **Detect Screens** once: the outputs then open fullscreen on your TV or projector by themselves. In other browsers, drag the window to the projector and double-click it for fullscreen.

### As a desktop app

Lumen runs on macOS 12.3 or later, and on Windows 10 and 11.

The desktop app is built with [Tauri](https://tauri.app). It's a small native app that uses the web engine already in the computer (Safari's on a Mac, WebView2 on Windows) instead of bundling a browser. It opens each output fullscreen on its display, adds ProPresenter's menus (File, Edit, Presentation and **Screens**: ⌘1 Audience, ⌘2 Stage, Live looks, Edit Looks…, Edit Layouts…, ⌥⌘1 Configure Screens…, Capture), and lists displays by their real names. Outputs come up as soon as an HDMI cable goes in and return when an unplugged screen is reconnected.

One-time setup:

- **Mac:** install Apple's command-line tools with `xcode-select --install`, then Rust with `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`. Close and reopen Terminal afterwards.
- **Windows:** install the Microsoft C++ Build Tools (the "Desktop development with C++" workload), then Rust from [rustup.rs](https://rustup.rs). WebView2 already comes with Windows 10 and 11.
- **Linux:** the WebKitGTK packages in [Tauri's prerequisites](https://tauri.app/start/prerequisites/), then Rust.

```sh
npm run desktop        # run the desktop app while you work on it (reloads as you edit)
npm run desktop:build  # build the finished, installable app
```

`desktop:build` puts the app in `src-tauri/target/release/bundle/`. On a Mac that's `macos/Lumen.app` (drag it into Applications) and a `.dmg` disk image; on Windows, an `.msi` installer and a setup `.exe`. The first build downloads and compiles the Rust libraries and takes several minutes; later builds are much quicker.

An app you build runs on your own computer. Before it can be handed to other Macs without the "unidentified developer" warning, it has to be signed and notarized with an Apple Developer account. Until then, right-click the app and choose **Open** the first time. A signed build also needs the camera entitlement (`com.apple.security.device.camera`) for Video Input; `src-tauri/Info.plist` already has the message macOS shows when it asks.

### Updates

The desktop app's **Update** button (at the top of **Settings**; also **Lumen ▸ Check for Updates…** on a Mac, **Help ▸ Check for Updates…** elsewhere, and **More ▸ Check for Updates…**) installs new versions of Lumen without building anything:

1. The repository is public, so Lumen checks and downloads without signing in. A GitHub token is only needed if GitHub says its limit for checks without one has been reached (or the repository is made private): **Add Token…** in the Update window takes a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with access to **Only select repositories ▸ lumen** and **Contents: Read-only**. Lumen keeps it in a file in its settings folder, on this computer only.
2. Lumen looks for a newer release when it starts and every six hours. When there is one, the **Settings** button gets a pink dot, and Settings says which version is ready.
3. Click it to see what's new, then **Install and Restart**. Lumen downloads the new version, checks its signature, replaces itself and starts again. (On Windows too it's the Lumen you opened that's replaced, also a copy unzipped from **Export Lumen…**, wherever it is.) Your library, playlists and settings are kept; if something is on the screens, playing or being recorded, Lumen says first that restarting ends it.

**Publishing a release.** Releases are built by GitHub Actions (`.github/workflows/release.yml`) for macOS (one app for Apple silicon and Intel) and Windows:

1. Raise `version` in `package.json` and `src-tauri/Cargo.toml` (Lumen only offers a release newer than itself).
2. Push that to `main`: the workflow starts by itself when the version in `package.json` hasn't been released yet. (Pushing a tag such as `v0.3.0`, or **Actions ▸ Release ▸ Run workflow** on GitHub, also starts it.)
3. The workflow makes a draft release (its notes are the commits since the last one), builds and signs both apps into it, then adds `latest.json` (what the Update button reads) and publishes it. It takes 15 to 25 minutes. Releases are immutable once published, so a version that has been published can't be used again: raise it.

The update files are signed with a private key kept as the repository secret `TAURI_SIGNING_PRIVATE_KEY` (**Settings ▸ Secrets and variables ▸ Actions**); its public half is `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`, and Lumen refuses any update not signed with it. Keep a copy of the private key somewhere safe: without it, no new version can be published to apps that already have this public key.

On a Mac, open the `.dmg` from the release: its window shows how to install (drag Lumen onto Applications) with a **Read Me First** file below for the first launch. The Mac background is drawn by `scripts/dmg-background.py`, and `.github/scripts/dmg-readme.sh` adds the Read Me during the release. The apps from a release are ad-hoc signed, not notarized, so the first time you open one downloaded with a browser, macOS asks: right-click it and choose **Open** (or **System Settings ▸ Privacy & Security ▸ Open Anyway**). Updates installed by the Update button don't ask again. If the Update window says macOS is running Lumen from a temporary, read-only copy (App Translocation, for an app downloaded with a browser), quit Lumen, make sure it's in Applications, run `xattr -dr com.apple.quarantine /Applications/Lumen.app` in Terminal once, and open it again. An app you build yourself with `npm run desktop:build` can update itself the same way.

**Updates without building the app (interface updates).** Most changes are to Lumen's interface (its pages, scripts and styles), not to the app around it (`src-tauri`). Those can be released without GitHub Actions, so without a Mac and without Actions minutes:

1. Raise `version` in `package.json` only, and commit it as "Interface update X".
2. `LUMEN_SIGNING_KEY=path/to/lumen-updater.key npm run interface-package` builds the interface and signs it with the update key, into `release/Lumen-<version>-interface.zip` (and `release/lumen-interface.json`). The package records the oldest app it runs on: the first full release after `src-tauri` last changed. If `src-tauri` has changed since the last full release, it refuses: that needs a full release. It also refuses a version no newer than that app, and a key other than Lumen's.
3. Either publish a release with both files (`gh release create vX release/Lumen-X-interface.zip release/lumen-interface.json`): uploading a release uses no Actions minutes, and the **Update** button installs it like any other version. Or hand the zip over, and install it with **Settings ▸ Updates ▸ Install from Zip…**. (Safari unzips what it downloads: then choose the `interface.zip` in the folder it made, with `interface.zip.sig` still beside it.)

Without a copy of the key, GitHub can do steps 2 and 3 with the key it keeps as `TAURI_SIGNING_PRIVATE_KEY`: push the "Interface update X" commit, then **Actions ▸ Interface update ▸ Run workflow** (`.github/workflows/interface-update.yml`, a few minutes on Linux). With **publish** off, the zip goes in a draft release tagged `vX-interface`, to download and hand over; with it on, it's published as release `vX` for the **Update** button. It doesn't queue behind other runs: if it would clash with one (another interface update, a full release of the same version, or, to publish, any full release being built), it stops at once and says why.

Lumen checks the package's signature (the same key as full updates), that it's for Lumen, and that the app is new enough for it, then keeps the package in its data folder and restarts. At every start it checks the package's signature again (a changed one is refused, and the built-in interface is used) and serves the interface from it, in place of the one built into the app; installing another while Lumen runs doesn't touch what the open window is using. **Go Back to …** in **Settings ▸ Updates** switches back to the interface it replaced (and again to switch forward). A later full update to a newer app leaves an older interface update unused. Lumen 1.0.9 is the first app that can take interface updates. **Export Lumen…** in **Settings ▸ Updates** (also **File ▸ Export ▸ Lumen App**) saves a copy of Lumen as a disk image or zip with the interface update in use inside it; the copy installs it the first time it opens, so it opens at the same version (also when **Install from Disk Image…** puts it on a Mac that has gone back from that update before).

**Installing a disk image (Mac).** **Settings ▸ Updates ▸ Install from Disk Image…** takes a whole Lumen app from a disk image, for when the **Update** button can't be used (no internet on that Mac, say): a release's `Lumen_<version>_universal.dmg`, or one **Export Lumen…** saved. Lumen opens a copy of the disk image, out of sight (so it can be open in Finder too), and checks what's on it: that it's Lumen, that it runs on this Mac (the universal one runs on every Mac; one for Apple silicon only is refused on an Intel Mac), that its signature is intact, and its version (an exported copy's is the interface update it carries). After **Install and Restart** (or **Install Anyway** for the same or an older version) it copies the app next to this one and swaps it in, as the **Update** button does, then restarts as the new one. macOS asks for an administrator's password only if this Lumen can't be replaced otherwise (installed by another account, say). Your library, media and settings stay as they are. A disk image has no signature from the update key: like dragging its app to Applications, it's trusted because you chose it. Lumen 1.0.38 is the first app that has this, but apps up to 1.0.54 never close a disk image they've opened, and macOS won't open one twice: there it works only with an interface update from 1.0.55 on, which opens the disk image once and so can't say its version first. It can't replace a Lumen running from a disk image or from macOS's temporary copy of a downloaded app (App Translocation: see above).

### Other scripts

```sh
npm test             # unit tests (Vitest)
npm run typecheck
npm run build        # production build into dist/
npm run format       # Prettier
```

## Where things are (for ProPresenter users)

| ProPresenter                                                                                                                                                                           | Lumen                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Toolbar: Search · Text, Theme · Show, Edit, Reflow, Bible, More                                                                                                                        | Same buttons, same order. Text and Theme drop down panels that apply to the selected presentation.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Toolbar: Media, Audience, Stage                                                                                                                                                        | Media toggles the media bin. Audience and Stage turn those screens on or off; the ring is green when they're showing and orange when some outputs aren't. Right-click either one to configure screens.                                                                                                                                                                                                                                                                                                                                             |
| Screens menu and Screen Configuration (⌥⌘1)                                                                                                                                            | Same layout: Audience and Stage lists with on/off switches and +, Identify Screens, Test Patterns, then per screen its name, size, Screen Color, Outputs, the output tiles, and Hardware / Color / Corner Pin / Alpha Key tabs. See Screens below.                                                                                                                                                                                                                                                                                                 |
| Bible: reference with Book › Chapter › Verse menu, Search, Options; translation with Verse and Reference boxes, License, +; Save As…                                                   | Same layout and options. See Bible below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Dividers between the panes (library, slides, media bin, live panel, and above the live panel’s tabs)                                                                                   | Same: drag to resize, double-click to reset. Edit mode’s slide list and inspector resize too. Sizes are kept; **Reset Sizes** in the toolbar (beside Media), or Settings ▸ Layout ▸ Reset Section Sizes, puts them all back.                                                                                                                                                                                                                                                                                                                       |
| Library and Playlist at the top left, items below with a Filter                                                                                                                        | Same (the Filter matches titles; Search in the toolbar finds words in the slides too). Libraries are Songs, Scripture, Announcements and Other, plus any made with **New Library**. Drag a presentation onto a library or playlist name to move or add it. Drag libraries and playlists up or down to reorder them. ⌘-click (Ctrl-click) or ⇧-click presentations to highlight several, then drag them or right-click ▸ Add to Playlist / Library: adding several to a playlist adds only the ones not in it yet (one on its own can go in twice). |
| Slide grid with numbered, colored group labels                                                                                                                                         | Same. Click a slide to go live (orange border), double-click to edit it. Drag a slide (or several selected ones) onto another to move it there, before or after it by which half you drop it on; this works in the grid, the list view and the editor's slide column. A group left empty goes away.                                                                                                                                                                                                                                                |
| Media bin along the bottom, with Playlists                                                                                                                                             | Same: All Media / Images / Videos, media Playlists and Video Inputs on the left. Click an item to play it on the Media layer, or a camera to show it underneath. Drag a video onto a slide to play it with that slide.                                                                                                                                                                                                                                                                                                                             |
| Preview with clear buttons on its right edge, ✕ for Clear All, Clear Groups underneath                                                                                                 | Same column in the same order: Audio, Messages, Logo (where ProPresenter has Props), Announcements, Slide, Media, Video Input. Each turns dark red while its layer is live. Clear All is the bar between the preview and the column, dark red while anything is up (brighter under the pointer); click anywhere on it. Clear Groups clear several layers at once.                                                                                                                                                                                  |
| Screen picker, transport, and Audio / Timers / Stage / Messages / Props tabs                                                                                                           | Same. The Audio tab is the audio bin.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Edit: slide list with group headers, Objects, canvas with rulers, Presentation / Slide inspector                                                                                       | Same. Drag or resize the text box, double-click to type on the slide. The Text tab formats one slide.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Reflow                                                                                                                                                                                 | Type the whole song as text with `[Verse 1]` headers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| File menu: New Presentation, New Playlist, New Library, Import ▸, Export ▸                                                                                                             | Same, in the desktop app's menu bar and under **More ▸ File**. Import has File…, Library…, Media…, PowerPoint or Keynote…, Text from Clipboard… and Import Bible…; Export has Presentation…, Presentation Bundle…, Text…, Slide Images…, Playlist…, Themes… and (desktop app) Lumen App. No Print.                                                                                                                                                                                                                                                 |
| Edit menu: Undo, Redo, Cut, Copy ▸, Paste ▸, Duplicate, Delete, Select All, Deselect All, Search, Spelling and Grammar ▸, Transformations ▸                                            | Same, in the menu bar and under **More**. In a text field they work on its text; elsewhere on the selected slides (⌘-click and ⇧-click select more), or the presentation or playlist item selected in the sidebar.                                                                                                                                                                                                                                                                                                                                 |
| Presentation menu: New Slide, Next/Previous Slide and Background, Clear Groups ▸, the Clear items, Clear to Logo, Show Triggered…, Reveal in Library, Show Slide on Stage Screens Only | Same, in the menu bar and under **More**, with the same function keys. Clear Logo (F4) stands where ProPresenter has Clear Props.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Screens menu: Audience (Enable, Live ▸, Edit Looks…), Stage (Enable, Edit Layouts…), Configure Screens…, Start Capture, Capture Settings…                                              | Same, in the menu bar and under **More ▸ Screens**, with the same keys. See Looks, Stage layouts and Capture below.                                                                                                                                                                                                                                                                                                                                                                                                                                |
| View menu: Show, Presentation Editor, Reflow Editor, Bibles, Continuous Playlist, Slide View ▸                                                                                         | Same, in the menu bar and under **More ▸ View**, with ProPresenter's Control-key shortcuts. See The View menu below.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Grid / Easy / Table buttons under the slides                                                                                                                                           | Same. Easy View shows just the words, large; Table View a row per slide with its picture and words.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Window menu: Minimize, Zoom, Fill, Center, Move & Resize ▸, Full Screen Tile ▸, Bring All to Front, New Windowed Output ▸, the windows                                                 | Same in the desktop app (on a Mac, macOS supplies Fill through Full Screen Tile, as it does for ProPresenter). New Windowed Output is under **More ▸ Window** in a browser too.                                                                                                                                                                                                                                                                                                                                                                    |
| Right-click menus                                                                                                                                                                      | Same: slides, group headers, the Edit canvas, library and playlist items, playlists, headers and media each have one. See Slides, groups and labels below.                                                                                                                                                                                                                                                                                                                                                                                         |
| Copy Style / Paste Style (⌥⌘C / ⌥⌘V)                                                                                                                                                   | Same: right-click a slide, or the Text tab's Copy Style and Paste Style buttons. Paste onto one slide, a group, or every slide.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Group and Label (right-click a slide), Edit Groups…                                                                                                                                    | Same. Picking a group starts it at that slide. Labels are colored tags on the thumbnails. **Edit Groups & Labels…** sets the lists.                                                                                                                                                                                                                                                                                                                                                                                                                |
| Transitions                                                                                                                                                                            | Thirteen kinds with direction, length and easing, for a slide (right-click, or its badge), a group, a presentation (the button under the slides), every slide (**Global**, the button under the preview) or media from the media bin.                                                                                                                                                                                                                                                                                                              |

## Features

- **Library** of songs, scripture and announcements, with search across titles and lyrics (a phrase is found where it runs on to the next line, too, and capitals, accents and punctuation don't matter: `10000` finds “10,000 Reasons”). Drop `.txt` lyric files on it to import them.
- **Playlists** for each service, with headers and drag-and-drop ordering. Advancing past the last slide continues into the next item.
- **Slide grid** or list with group colors (Verse, Chorus, Bridge…). Click a slide to put it live.
- **Edit mode** to move and resize the text box, type directly on the slide, and give a slide its own background, formatting, caption and stage notes. Words still being typed when Lumen quits are on their slide when it opens again.
- **Bold, italic and underlined words**: while typing on a slide (Edit mode or Quick Edit), select words and press **B**, **I** or **U** (or ⌘B, ⌘I, ⌘U; with nothing selected, the word at the caret). They show on the screens, thumbnails, the stage display's slide, recordings and slide images, and appear as `<b>`, `<i>` and `<u>` in Reflow, so they move with the words. While the words are being edited, ⌘Z and Edit ▸ Undo take back the typing and formatting, not the presentation's last change.
- **Text size while you type**: the size's arrows in Edit's **Text** tab (hold one down to keep going) change the words as you watch, also with words selected, and ⌘Z takes it back there and then. Words that fill their box get no larger while Scaling keeps them in it (**Scale Text Down to Fit**): make the box bigger, or set Scaling to **None**. A step down starts from the size they're shown at.
- **Reflow** where the lyrics text is the whole presentation: groups, slides, arrangement, captions and stage notes. Edit-mode changes survive reflowing.
- **Themes** with font, size, colors, shadow, outline, alignment, margins, a lower-third box, and color, gradient or media backgrounds. Text shrinks automatically to fit. In Edit Theme, the Background switch **Media from the Media bin replaces it** can be turned off so the theme's background stays up over media playing from the Media bin (which keeps playing underneath), e.g. scripture on black during a looping video. Per-presentation formatting from the Text button sits on top of the theme.
- **Fonts**: Copperplate from the computer (with a free bundled stand-in), any installed font by name, and font files you add (see below).
- **Copyright line** (title, author, publisher, CCLI song and license numbers) on the first and last slides when "Show On Screen" is on.
- **Transitions**: Cut, Dissolve, Fade, Push, Slide, Reveal, Wipe, Split, Iris, Zoom, Blur, Flip and Cube, with a direction, length and easing, for one slide, a group, a presentation, every slide (global), and media backgrounds. One panel sets any of them, with a preview that plays the transition.
- **Undo and redo** for every change to the library, slides, playlists, themes and messages (see Undo below).
- **Right-click menus** everywhere, **Copy / Paste Text Style**, **group presets** and **slide labels** (see Slides, groups and labels below).
- **Media bin** for images (JPEG, PNG, GIF, WebP, AVIF, BMP, SVG) and videos (MP4, MOV, WebM), in media playlists if you like. Pictures and videos fill the screen, cropped to its shape; a GIF is shown whole, with the screen's color (black unless you set one) at its sides, and one made to play only once plays each time it's shown. In the desktop app, media is kept as files, as in ProPresenter: the media bin's images and videos in **Documents ▸ Lumen ▸ Media ▸ Assets** and the Audio tab's tracks in **Media ▸ Audio**. Anything imported (or dropped in) is copied there and played from there (a big video says how far along it is), and media from earlier versions moves there by itself at launch. If a file is moved or deleted in Finder, its item says **File missing** (**Missing** for a track): click it, or right-click it, to **Reconnect File…** (choose the file, which is put back in the folder) or **Delete…** it. Renaming an item in Lumen (right-click ▸ **Rename…**) renames its file too, which keeps its extension; it plays on meanwhile, and gets a number if another file there has the name. Deleting an item takes its file out of the folder. Undo puts it back; the next time Lumen opens, it goes to the Trash (the Recycle Bin on Windows). A file that another item plays too stays, and so do files Lumen isn't using. In a browser, the browser keeps media itself. Presentations are in Finder too: **Documents ▸ Lumen ▸ Libraries** has a folder for each library with a `.lumen` copy of each presentation, named after it, which follows it as it's edited (or its theme is), renamed, moved to another library or deleted (Lumen's own library stays the original; File ▸ Import opens the copies). Right-click a presentation or a library ▸ **Show in Finder** to go to it. Videos have a transport (time, scrubbing, ±10 seconds, pause, restart) and loop, stop, clear or play the next one when they end. A video that can't be played (its file damaged, or in a format this computer can't play) says so and does what it's set to when done, so one set to play the next goes on to it (if none of them can play, the Media layer clears). A video dropped on a slide plays when that slide is shown. Media goes onto slides, but not the other way: dragging a slide (or its picture) into the media bin does nothing; the media bin and the Audio tab only take files from outside Lumen (Finder, the desktop). Click in the media sidebar and ↑/↓ move through its rows (All Media, Images, Videos, Backgrounds…); click an item and the arrow keys move to the one beside, above or below it, showing it as a click would. The item on screen is outlined in gold while you work in the media bin, and gray once you click somewhere else. Drag an item onto another to reorder them (it goes before or after it, by which half you drop it on); in a media playlist that changes the playlist's order. ⌘-click (Ctrl-click) or ⇧-click items to highlight several without showing them (or drag a box over them from the open space around them, as with slides); dragging or right-clicking one of them acts on them all, and adding them to a tab or playlist adds only the ones not there yet (a tab they're all in offers to take them out). Right-click ▸ **Show in Finder** (in the desktop app; Explorer on Windows) opens Documents ▸ Lumen ▸ Media ▸ Assets (audio: Media ▸ Audio) with the item's file selected. Dragging near the top or bottom of any list scrolls it.
- **Layers** as in ProPresenter: Video Input, Media, Slide, Announcements, Logo, Messages and Audio, each cleared on its own or with a **Clear Group** (see Layers below).
- **Audio bin** in the live panel: music and sound effects that play from this computer, loop if you like, and fade out when cleared.
- **Announcements**: a presentation can play on its own layer over the slides, and any presentation can advance by itself (an announcement loop).
- **Video Input**: webcams, capture cards and virtual cameras (OBS, NDI) as a live layer under everything.
- **Countdown timer** (Timers tab, for the stage display only; the audience sees it only through the `{countdown}` message), either a duration or a time of day. Counting to a time of day, it shows the time left until then even before it's started, and its Pause button is Stop (it can't wait). It stops at 0:00 (no overtime) and goes back to its length, ready to start again; the stage screen shows 0:00 for 5 seconds, then the timer disappears from it until it's started or reset.
- **Messages** on the audience screen, with `{countdown}` and `{clock}` tokens. Built-in `{countdown}` and `{clock}` messages, always under the new-message box, show the timer or the time on their own. Press Return in a message to show it; Return in the new-message box adds the message and shows it (+ adds it for later).
- **Stage display** showing the current and next slide, notes, clock, timer, and a flashing message to the stage.
- **ProPresenter import** of `.pro` presentations, `.proplaylist` playlists and `.rvbible` Bibles (see below).
- **PowerPoint and Keynote import** into their own library, with their slides editable in Edit mode (see below).
- **Bible mode**, laid out like ProPresenter's (see Bible below), from the King James Version or the Spanish Reina-Valera 1909, which come with Lumen, from Bibles you import (all of these work without the internet), or from public-domain translations via [bible-api.com](https://bible-api.com). A verse too long for the template at its font size goes over two or more slides (each labelled with the verse), split at the end of a sentence or clause, as in ProPresenter; a bigger font means shorter slides. Each split verse has its label in a color (Settings ▸ Split Verse Colors chooses the colors and their order), the next split verse in the next color.
- **Verse of the day**: a well-known verse each time Lumen opens, from one Bible or from two side by side, such as English and Spanish (see Bible below).
- **File menu** like ProPresenter's: new presentations, playlists and libraries; import songs, folders, media, text from the clipboard and Bibles; export presentations, bundles, text, slide images, playlists and themes (see The File menu below).
- **Edit menu** like ProPresenter's, for text fields and for slides: select several slides (⌘-click, ⇧-click, Select All) and cut, copy, paste (or paste and match style), duplicate or delete them, or copy and paste their text style (see The Edit menu below).
- **Deleting** that asks first for anything holding other things, goes straight away for a slide, and can always be undone (see Deleting below).
- **Persistence**: everything saves automatically. The desktop app also backs the whole library up every day (see Backups below), and Settings backs it up to a file and restores it. If the saved library can't be opened, Lumen says so and starts with the sample one, and keeps the one it couldn't open: **Settings ▸ Library** saves it to a file or deletes it.
- **Keeps going**: a slide or panel that can't be shown says so in its own place, with **Try Again**; the rest of the window and the screens carry on. If the whole window has to start again (it crashed, or was reloaded), the screens keep showing what they had, and the window comes back with the same slide, media, music, messages and countdown live. If it has to start again twice within half a minute, nothing is put back, as what was live may be what's bringing it down.

## Slides, groups and labels

**Selecting slides.** Click a slide to show it; ⌘-click or ⇧-click to select more without showing them; or, in Show mode, drag a box over slides from the space around them (⌘ or ⇧ adds to the selection). A click on empty space selects none. Edit's commands and the right-click menu work on all the selected slides.

Right-click a slide (in Show mode's grid or list, or Edit mode's slide list) for:

- **Show Slide**, **Edit Slide**, **Cut / Copy / Paste / Duplicate**, **Insert Blank Slide**, **Delete Slide**. Copied slides paste into any presentation, Bible verses included.
- **Copy Text Style** and **Paste Text Style**: the font, size, weight, color, caps and alignment as the slide shows them (not the text box's position). **Paste Text Style To** puts it on the slide's group or every slide; on every slide it becomes the presentation's formatting. **Clear Text Style** goes back to the theme.
- **Quick Edit** (at the top of a text slide's right-click menu): the slide, larger, in a panel, to type its words in place without leaving Show. They change on the slide as you type (also on screen if it's live), shrinking to fit; Escape, Done or a click elsewhere closes it, and Undo takes the whole edit back.
- **Group**: ProPresenter's list, with its colors: Verse and Verse 1–6, Chorus and Chorus 1–4, Bridge and Bridge 1–3, PreChorus, Tag, Intro, Ending, Outro, Interlude, Vamp, Turnaround and Blank, or **New Group…**. Typed and imported groups get the same colors (Verse 7 takes Verse's). Any group can be given any color: the color well in **Edit Groups…** and in the inspector, or **Color ▸ Any Color…** on a group's right-click menu, opens a color picker (drag for hue and shade, type a hex code, or pick ProPresenter's group colors). As in ProPresenter, a group starts at the slide you pick it on, and the slides after it in its old group come along. Picking a group on a group's first slide renames and recolors that group. **Ungroup** (at the top of the menu, and in the inspector's group menu) works as in ProPresenter: on a group's first slide, the group joins the group of the slide before it (the first group goes grey); on a slide already in the group of the slide before it, that slide and the slides after it in the group go grey (no group). Ungrouping again joins them back to the group before.
- **Label**: a colored tag on the thumbnail, a cue for whoever runs slides (Welcome, Prayer, Offering, Key Change, Last Time…). **Edit…** opens a small panel under the slide: type any name (or pick a saved one from its list) and a color, and it goes on the slides as you type. A new name can be kept with **Save to global labels**. With several slides selected, the label goes on all of them.
- **Transition**: the default, or a kind (by direction, for those that move), a **Duration**, an **Easing**, or **Transition Options…** for the transition panel. A slide with its own transition shows a small badge; click the badge to change it.

Right-click a **group header** in Edit mode to rename it, recolor it, pick a preset, add a slide, duplicate it, paste a text style on all of its slides, give them a transition, or delete it. **Edit Groups & Labels…** (from the Group and Label menus, the Slide inspector or Settings) changes the lists of groups and labels; slides already using one keep theirs. Groups typed in Reflow, made with **New Group…**, or imported take the list's colors, found by name as for Apply Globally below ("Chorus [Final]" typed is a chorus too); a ProPresenter file keeps its own color for a group unless you've changed that group's color in the list. **Apply Globally…** under the groups gives the groups already in every presentation the list's colors and spellings, once (it says how many it changes first, and ⌘Z undoes it). A group named as one in the list takes its color, and its name as the list writes it: PreChorus becomes Pre-Chorus, chorus becomes Chorus. One named as its section in another language (Coro is Chorus, Verso 2 is Verse 2), or with a number the list doesn't have (Verse 7 is Verse), takes that one's color and keeps its name. A group whose name is more than that ("Chorus [Final]") is left as it is, and so is one whose new name another group in its presentation already has, so the two stay apart.

The Slide inspector in Edit mode has the same choices: the slide's group, its label, and its transition. The Text tab has **Copy Style** and **Paste Style**.

### Transitions

| Kind     | What it does                                    | Directions            |
| -------- | ----------------------------------------------- | --------------------- |
| Cut      | Straight to the next slide                      |                       |
| Dissolve | The next slide fades in as this one fades out   |                       |
| Fade     | This slide fades out, then the next fades in    |                       |
| Push     | The next slide pushes this one off              | ← → ↑ ↓               |
| Slide    | The next slide slides in over this one          | ← → ↑ ↓               |
| Reveal   | This slide slides away, uncovering the next     | ← → ↑ ↓               |
| Wipe     | An edge sweeps across, revealing the next slide | ← → ↑ ↓               |
| Split    | The next slide opens out from the middle        | sideways, up and down |
| Iris     | The next slide opens in a growing circle        |                       |
| Zoom     | The next slide grows in as this one grows away  |                       |
| Blur     | Blurs out, and the next slide comes into focus  |                       |
| Flip     | Turns over like a card                          | ← → ↑ ↓               |
| Cube     | Turns like the sides of a cube                  | ← → ↑ ↓               |

Each has a length (0.1 to 3 seconds) and an easing: **Even**, **Ease In**, **Ease Out** or **Ease In & Out**. Each kind starts with the easing that suits it, such as Even for a wipe and Ease Out for a slide.

The **transition panel** sets them all, with a preview that plays the one you're choosing. Its tabs are the levels a transition can be set at:

- **Slide**: just this slide. Open it by right-clicking a slide, then **Transition ▸ Transition Options…**, by clicking a slide's transition badge, or from the Slide inspector. **Use for All of “Chorus”** and **Use for Every Slide** apply the slide's transition more widely.
- **Group**: every slide in the group. Right-click a group header in Edit mode.
- **Presentation**: every slide in the presentation without its own. Use the button under the slides in Show mode, the Presentation inspector, or right-click the presentation in the library. **Clear Them** removes the slides' own transitions.
- **Global**: every slide of every presentation, unless the presentation or slide has its own. Use the **Global** button under the preview, or Settings. **Use Global Everywhere** clears every presentation's and slide's own transition.
- **Media**: backgrounds from the media bin, as they start, change and clear. Right-click a media item, or use Settings.

A slide comes on screen with its own transition, else its presentation's, else the global one. A background that changes with the slide (a slide's own background, or a different theme's) moves with it, so a Push pushes both. Clearing a layer fades it out. Going through slides faster than their transition (holding an arrow key, or a clicker pressed quickly) doesn't stack them up: a slide still on its way in is cleared when the next one comes, so the words never overlap more than the one change. Messages and the logo fade over the global transition's length. ProPresenter's transitions import as the nearest kind, with their direction and length.

## Undo

**⌘Z** (Ctrl+Z) undoes, **⇧⌘Z** (Ctrl+Shift+Z, or Ctrl+Y) redoes. They're also in **Edit** (in the desktop app's menu bar, or under **More ▸ Edit**), named after the step they'd take ("Undo Delete Slide"). A note at the bottom of the window says what was undone, and in which presentation.

- Each action is one step: deleting, cutting or pasting slides, a group or label, a pasted text style, a transition, a rename, moving a playlist item, an import.
- Typing in a field, or dragging a slider or color, is one step for as long as you keep at it.
- In a text field, ⌘Z undoes the typing, as usual (and what was done to the words' look and size, on a slide); click outside it to undo whole steps.
- Showing slides, clearing the screen, Bible mode's passage, screen setup, pane sizes and other preferences aren't edits and stay as they are.
- Up to 200 steps, until Lumen is closed. A deleted media file is kept until the next launch, so undoing brings it back.

## Deleting

Everything can be deleted from its right-click menu, its trash button, or the **Delete** (⌫) key:

| What                                   | How                                                                                                                                                  |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| A presentation                         | Select it in the library and press Delete, or its trash button. Lumen asks first, saying which playlists it comes out of and whether it's on screen. |
| An item in a playlist                  | Select it and press Delete: it comes out of the playlist (the presentation stays in the library) and the next item is selected.                      |
| Slides                                 | Select them (⌘-click, ⇧-click for more) and press Delete, or right-click. They go straight away, and the next slide is selected.                     |
| A group                                | Right-click its header in Edit mode. A group of several slides asks first.                                                                           |
| A library or playlist                  | Right-click it, use its trash button, or select it and press Delete. Deleting a library deletes the presentations in it, after asking.               |
| Media, themes, media playlists         | Right-click, or the trash button. Lumen says which slides and themes use the media.                                                                  |
| Imported Bibles, added fonts, a screen | Settings and Screen Configuration. These are files on the computer rather than library edits, so they can't be undone.                               |

Anything else can be undone with ⌘Z, and the note at the bottom of the window says so. Lumen's questions are its own windows (Return answers yes, Escape no), so they work the same in the desktop app, whose web view has no browser dialogs.

## The Edit menu

In the desktop app it's in the menu bar; in a browser it's under **More ▸ Edit**. As in ProPresenter, what each command works on depends on where you are: in a text field, the text; in the library or a playlist, the presentation or entry selected there; anywhere else, the **selected slides**.

Click a slide to select it (in Show mode it also goes live, and the selection follows the slides as you advance). **⌘-click** (Ctrl-click) adds or removes a slide, and **⇧-click** selects the run from the last slide clicked, or from the one the arrow keys have gone on to since, in the order you see them (a repeated chorus too); neither ever puts a slide on the screens. Selected slides have a blue ring; the live one is orange. Slides that advance by themselves leave the ring where you put it. In a continuous playlist, a slide right-clicked in another song is the one Copy, Paste, Delete and the Edit button work on, and the arrow keys still go on in the song they were in. Edit mode's slide list selects the same way.

| Command                       | Keys    | On slides                                                                               | In a text field                                                              |
| ----------------------------- | ------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Undo, Redo                    | ⌘Z, ⇧⌘Z | The last change to the library (see Undo)                                               | The typing                                                                   |
| Cut                           | ⌘X      | Copies the selected slides and deletes them                                             | The selected text                                                            |
| Copy ▸ Copy                   | ⌘C      | The selected slides                                                                     | The selected text                                                            |
| Copy ▸ Copy Text Style        | ⌥⌘C     | The first selected slide's font, size, color and alignment                              |                                                                              |
| Paste ▸ Paste                 | ⌘V      | Copied slides, after the selected ones (in any presentation), and selects them          | Text from the clipboard                                                      |
| Paste ▸ Paste and Match Style | ⌥⇧⌘V    | The same, without the copied slides' own formatting, so they look like their neighbours | Plain text                                                                   |
| Paste ▸ Paste Text Style      | ⌥⌘V     | The copied text style onto every selected slide                                         |                                                                              |
| Duplicate                     | ⌘D      | Each selected slide, the copy after it                                                  |                                                                              |
| Delete                        | ⌫       | The selected slides, straight away (Undo brings them back)                              | The selected text                                                            |
| Select All, Deselect All      | ⌘A, ⇧⌘A | Every slide of the presentation (in Show mode, those it shows), or none                 | The field's text                                                             |
| Search                        | ⌘F      | Opens Search, for titles and lyrics                                                     | Opens Search                                                                 |
| Spelling and Grammar ▸        |         |                                                                                         | Check Spelling While Typing, and on a Mac the rest of macOS's spelling tools |
| Transformations ▸             |         |                                                                                         | Make Upper Case, Make Lower Case, Capitalize the selected words              |

The right-click menu of a selected slide works on all the selected slides too (**Copy 3 Slides**, **Delete 3 Slides**…). Items that can't run where you are turn grey. On a Mac, macOS adds its own Writing Tools, AutoFill, Start Dictation and Emoji & Symbols at the bottom, as it does to every Edit menu. With a Save or Open panel in front, Edit's commands go to it.

## The File menu

In the desktop app it's in the menu bar; in a browser it's under **More ▸ File**.

- **New Presentation** (⌘N) asks for its name (like New Playlist and New Library), then makes a presentation in the open library with one blank slide in a group called "Group", on no background (transparent, so it shows over whatever media is playing), and opens it in Edit mode, as ProPresenter does. Its **Background** in the Presentation tab can be None (transparent), a color, or the theme's; a slide's own background still wins.
- **New Playlist** and **New Library** ask for a name. Libraries can be renamed (double-click) and deleted like playlists, and a presentation can be moved between them by dragging it onto one or from its **Library** menu. Right-click a library ▸ **Icon** to give it the box, Scripture, PowerPoint, treble clef or music notes icon.
- **Import ▸**
  - **File…** (⇧⌘I): ProPresenter `.pro` presentations and `.proplaylist` playlists, `.txt` lyrics, `.rvbible` Bibles, PowerPoint `.pptx`, `.ppsx`, `.pptm` and `.ppsm` and Keynote `.key` files, and Lumen's own exports. Songs go into the open library; PowerPoint and Keynote presentations into the PowerPoint & Keynote library.
  - **Library…**: choose a folder (a ProPresenter library folder, or any folder of `.pro` and `.txt` files). It becomes a new library named after the folder.
  - **Media…**: images (iPhone HEIC photos become JPEG) and videos to the media bin, and audio to the Audio tab.
  - **PowerPoint or Keynote…**: PowerPoint and `.key` presentations (see Importing PowerPoint and Keynote).
  - **Text from Clipboard…**: the copied text in a window, with a title, a library, and where new slides start: at blank lines, or every 1, 2 or 4 lines. `[Chorus]`-style headers make groups. **Paste** reads the clipboard again.
  - **Import Bible…**: a ProPresenter `.rvbible`, for Bible mode.
- **Export ▸** (the first four export the selected presentation; right-click a presentation for them too)
  - **Presentation…**: a `.lumen` file with its slides and the theme it uses. A PowerPoint or Keynote presentation always exports as a bundle, since its slides are pictures.
  - **Presentation Bundle…**: a `.lumenbundle` with the images and videos its slides and theme use as well.
  - **Text…**: the words as `.txt`, with `[Group]` headers, which imports back.
  - **Slide Images…**: every slide as it looks on screen (with its copyright line, and Linked Text's words), as JPEG or PNG at 1280×720, 1920×1080 or 3840×2160. The desktop app asks for a folder, and again before it replaces pictures there; a browser downloads a `.zip`.
  - **Playlist…**: the open playlist as a `.lumenplaylist`, with its presentations, themes and media.
  - **Themes…**: the themes you tick, as a `.lumenthemes` file, with their background media.
  - **Lumen App ▸ Disk Image… / Zip…** (desktop app): a copy of Lumen itself, to install on another computer. The disk image is like the downloaded one (the app, Applications and the Read Me); Windows exports a zip. Only the app goes: presentations, libraries and media stay in Documents ▸ Lumen.

Importing a Lumen file adds its presentations as new ones (to the open library), and its playlist, themes and media. A theme or media file the library already has is shared rather than copied. Exports save through the system's Save panel in the desktop app, and as downloads in a browser. In the desktop app, bundles, playlists and themes can hold videos of any size: they're copied straight from one file to the other. A file an export replaces stays as it is until the new one is whole. When an image or a video can't be found, the rest is exported, and a notice names what's missing. To move everything to another computer, use **Settings ▸ Back Up Library…** and **Restore Backup…**. A backup doesn't include media: copy **Documents ▸ Lumen ▸ Media** to the same place on the other computer first, and the restored library finds its images, videos and tracks there.

**Backups.** The desktop app backs up the whole library by itself: one file for each day something changed, in **Documents ▸ Lumen ▸ Backups**, kept up to date while Lumen is open. The latest 14 days that have one are kept, and older ones are deleted. **Settings ▸ Library ▸ Restore Backup…** lists them; restoring one can be undone, and the library it replaces is backed up first. So is a library erased with **Reset…**. When many songs disappear at once, the next backup goes in a file of its own, so the one that has them stays. **Back up automatically every day**, in the same place, turns this off. Like the ones you make yourself, these backups don't include media or imported Bibles.

## The Presentation menu

In the desktop app it's in the menu bar, after Edit; in a browser it's under **More ▸ Presentation**.

| Item                                                     | Keys    | What it does                                                                                                                                                |
| -------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New Slide                                                | ⇧⌘N     | A blank slide after the selected one (or the last one shown), open in Edit mode                                                                             |
| Next Slide, Previous Slide                               | → ←     | As the arrow keys: through the presentation, on into the next playlist item; in Bible mode, through the verses                                              |
| Next Background, Previous Background                     | ⌘→ ⌘←   | The next or previous image or video on the Media layer: in the media playlist it was started from, else the media bin                                       |
| Clear Groups ▸                                           | F1      | **Clear All**, each of your clear groups, and **Configure Clear Groups…**                                                                                   |
| Clear Slide, Media, Logo, Audio, Messages, Announcements | F2–F7   | One layer each. Clear Logo stands where ProPresenter has Clear Props                                                                                        |
| Clear to Logo                                            | F12     | Everything off the screens but the logo (set one in the Props tab first)                                                                                    |
| Show Triggered Presentation, Announcement                | ⌘L, ⇧⌘L | Opens the presentation that's on the slide or Announcements layer, in the playlist or library it was started from                                           |
| Reveal in Library                                        | ⌥⌘L     | Shows the selected presentation in its library                                                                                                              |
| Show Slide on Stage Screens Only                         | ⌘0      | Sends the selected slide to the stage screens (with the slide after it as next) and leaves the audience screens as they are, until the next slide goes live |

The function keys are ProPresenter's: F4 now clears the logo and F6 the messages (they used to be the other way round).

## Videos and the media bin

**Importing.** Press + in the media bin, or drop files on it (or on a slide): images, and videos as MP4 (H.264 plays everywhere), MOV or WebM.

**Files this computer can't show or play.** Lumen tries each picture, video and song as it's added, and says so then, rather than in the middle of a service, if this computer can't show or play it, and what to do about it. One to know about: an iPhone films in HEVC, which every Mac shows but a Windows PC may need “HEVC Video Extensions” from the Microsoft Store for. Without it, such a video plays as sound over a black screen. (To film in a format that plays everywhere, choose Settings ▸ Camera ▸ Formats ▸ **Most Compatible** on the iPhone.) In the media bin, such a file says “Can't be shown”; should one go live anyway, Lumen says so again. A picture that can't be shown leaves the screens empty: the congregation never sees a broken-picture sign.

**iPhone photos (HEIC).** HEIC and HEIF photos become ordinary JPEGs as they're added, so every screen, browser and computer can show them. The name stays (`IMG_4821.HEIC` becomes `IMG_4821`), the photo keeps its orientation, and one larger than 4K (3840 pixels on its longest side) is scaled down to that, which is plenty for any projector and keeps the library small. On a Mac (and in Safari) macOS does the converting; elsewhere Lumen loads a HEIC decoder the first time it needs one, which takes a second or two per photo. Files with a `.heic` name, a HEIC type, or HEIC contents under another name are all recognised. On a Mac, TIFF pictures are converted too (to PNG if they're see-through); elsewhere Lumen asks for a PNG or JPEG instead, as nothing there can read them. Lumen checks each video can be played on this computer and says so if not (an HEVC or ProRes file in a browser without that codec, say). Audio files go to the Audio tab.

**The media bin's own tabs** (Backgrounds, Countdowns, Outro, Logo) fill themselves from names, but you can add and remove anything by hand: drag media onto the tab in the sidebar (or drop files there to import them into it), use **Add from Media Bin** at the top of the tab (or right-click the tab ▸ **Add from Media Bin…**), or right-click an item ▸ **Tabs** and tick or untick a tab. Removing an item from a tab (its trash button there, or untick it) keeps it in All Media. Countdowns and Outro take videos; Backgrounds and Logo, images or videos.

**Backgrounds.** Images and videos to show behind the words have their own **Backgrounds** tab in the media bin, above Countdowns. **Random Background**, in the media bin's top bar beside the media transition, puts one of them (not the one up now) on the audience screen. Ones named like a background ("Background", "Backdrop", "Fondo") go there by themselves, as do items imported while the tab is open; right-click any image or video ▸ **Background** to put it there (or take it out). Removing one in the tab only takes it out of the tab; it stays in All Media.

**Countdowns.** Countdown videos have their own **Countdowns** tab in the media bin (they're in All Media and Videos too). Videos named like one ("Countdown", "Cuenta regresiva") go there by themselves, as do videos imported while the tab is open; right-click any video ▸ **Countdown** to make it one (or not). A countdown holds its last frame when it ends. As it runs out, music on the Audio layer fades to silence over its last seconds (evenly to the ear: halfway through the fade it sounds half as loud) and then clears, and the countdown's own sound fades with it. **Countdown Fade**, in the Audio tab, sets when the music starts to fade (10 seconds before the end by default; 0 stops it at the end without fading) and what sets it off: **Countdown videos**, the **Timer** (the Timers tab's countdown, which has the same switch), or both. If a countdown is cleared, pushed back (rewound) during the fade, or the timer paused or reset before its end, the music comes back up; a countdown video pushed back after it has ended brings back the music its end stopped, where it was. **Play a Random Countdown** (Countdown Videos, at the top of both the Timers tab and the Audio tab) puts one of the countdown videos (not the one up now) on the audience screen, clearing everything else: the slide, messages, announcements, the logo, video input, and music other than its own playlist. **With music** under it picks an audio playlist that starts with the countdown (shuffled if the playlist is), or No music; pressing the button again while that playlist plays keeps the music going. **Show the logo when it ends** (on unless you untick it) brings the logo up, clearing the words and the countdown, when a countdown video finishes.

**Outros.** Outro videos, for the end of the service, have their own **Outro** tab in the media bin, under Countdowns. Videos named like one ("Outro", "Despedida", "Closing") go there by themselves, as do videos imported while the tab is open; right-click any video ▸ **Outro** to make it one. One is the **active outro**, marked with a corner bookmark (like a felt one over a page's corner) in the media bin: the first outro, or the one you choose with right-click ▸ **Active Outro**. **Outro**, the button after the gear beside the clear buttons, plays it on the Media layer (again while it's playing: from the start). An outro starting (Play Outro, or clicking one) clears everything else on screen: the slide, messages, announcements, the logo and video input go, and the music on the Audio layer fades out, so the outro and its own sound play alone (while a muted outro has no sound, so the music plays on). Outros hold their last frame when they end. In **Settings ▸ Outro**, **When the outro ends, show the logo** brings the logo up (clearing the words and the background) as soon as an outro video finishes, and **With the logo, play** starts an audio playlist with it (shuffled, if the playlist is). Removing a video in the Countdowns or Outro tab (its trash button, or right-click ▸ **Remove from Countdowns** / **Remove from Outro**) only takes it out of that tab; it stays in All Media. The Countdowns, Outro and Logo icons and the bookmarks are light blue with the pink highlight and red with the blue.

**From Player.** [Player](https://github.com/BlueMoon1337/Player), the multitrack player, has **Random Countdown** and **Fade Out Music** boxes before its song list and an **Outro** box after it: clicking one plays a random countdown or the active outro here, as the buttons do, or fades the music on the Audio layer out (over Player's Fade Length) and clears the screen to the logo: everything else on it (slide, media, messages, announcements, video input) goes at once and the active logo comes up, music playing or not, whether Player is on this computer or another one on the same network. Player's boxes show what's here: how many countdowns, the track playing, the outro's name. Lumen answers Player on the local network (UDP port 57312) and never sends anything by itself; the first time, macOS asks to let Lumen use the local network: click **Allow**. **Settings ▸ Player ▸ Player can play the countdown and outro, and fade the music** (on unless you untick it) turns this off.

**Pairing Player.** Player on another computer has to be paired before Lumen does anything it asks, so nobody else on the network can. In Player, click a Lumen box (it says **Pair with Lumen**) or **Settings ▸ Connections ▸ Lumen ▸ Pair…**: Lumen shows a six-digit code for two minutes; type it into Player. The code shows in a corner of the operator window, so the slides stay usable underneath; only the computer that asked can type it in. **Don't Pair** stops it working, and Lumen turns down new requests for a minute. Lumen shows no code while **Settings ▸ Player** is off. **Settings ▸ Player** lists the paired Players, each with **Remove**. Player on this computer needs no pairing. Lumen keeps only a fingerprint of each Player's key, not the key itself.

**Logos.** The **Logo** tab, under Outro, works the same way for logos: images or videos named like one ("Church Logo"), imported while the tab is open, or marked with right-click ▸ **Logo**. The **active logo** has the corner bookmark (right-click ▸ **Active Logo**, the logo button on an item, or the Logo setting chooses it), and **Logo**, the button after Outro, shows it over everything on the audience screen, clearing the slide's words and the background (the Media layer) as it does, or hides it. Showing a slide or putting media up from the media bin takes the logo down. Removing an item in the Logo tab only takes it out of the tab.

**Audio playlists and the Audio Library.** The Audio tab has **Playlists** under Countdown Fade: press **+** to make one, then drag tracks from the Audio list onto it (or onto a track in it, to put them before that one; drag tracks within a playlist to reorder them). Dropping audio files on a playlist imports them into it. Click a track in a playlist to play from there: when it ends the next one plays, and after the last the Audio layer clears, unless the playlist loops (its ↻ button, or right-click ▸ **Loop Playlist**), when it starts over. A track that can't be played (its file missing or damaged, or in a format this computer can't play) is skipped, with a notice saying which; if none of them can play, the Audio layer clears. Paused or played from outside Lumen (a keyboard's play/pause key, say), the live panel shows it. The ⤨ button (or right-click ▸ **Shuffle**) plays a playlist's tracks in a random order, each once a round; the ▷ button plays a playlist from the top (or, shuffled, from a random track); right-click it to rename, import into or delete it, and right-click a track to remove it. Deleting a playlist keeps its tracks. Drag playlists up or down to reorder them. Only the track playing can loop (its ↻ button, shown while it plays, or right-click ▸ **Loop**): it stops looping when it stops or another track plays. The Audio list is in alphabetical order. **Audio Library**, beside the Audio header, opens a window with every audio file: search them, sort by name (the default), date added or length, play one (▷ or double-click), loop it, see which playlists it's in, **Shuffle** every track in the library, and select several (⇧ or ⌘-click) to **Add to Playlist** (an existing one or a new one). Drop audio files on the window to import them. While a track plays, the live panel shows it with ⏮ (the song before; the first one starts again), restart, pause and ⏭ (the next song), and a position bar. While a playlist (or the shuffled Audio Library) plays, **Up Next** (under Countdown Fade, above Playlists) shows the track playing and the ones that follow, in the order they'll play, with their lengths (the next five, and the rest under an arrow); shuffled, that's the round's real order, worked out when the round starts (tracks added meanwhile join the end, and ⏮ puts the track you went back from first again). It says what happens after the last (the music stops, the playlist starts over, or a new shuffled round), and clicking a track in it plays that one now. Drag tracks in Up Next to change the order they'll play in, or right-click one ▸ **Play Next** or **Play Last**: that's for this time through only, and the playlist keeps its own order (a looping playlist starts over in it). The Audio tab remembers which sections and playlists you've closed, when you switch tabs and from one launch to the next. **Crossfade Songs** (the crossfade button in the Playlists header, or **Settings ▸ Audio**, where a slider sets its length from 1 to 5 seconds) fades each track in a playlist into the next, starting the next one that many seconds before the end, and fades a track you start while another is playing in as the other fades out.

**Playlists.** As in ProPresenter, the media bin's **Playlists** (+ to add one) keep media in an order, e.g. a service's walk-in loop, countdown and offering video. Importing while a playlist is open puts the files in it; drag tiles from All Media onto a playlist to add them; right-click to rename, delete, or take an item out (it stays in All Media).

**Playing.** Click a video to put it on the Media layer, again to clear it (a double-click counts as one click). Under the preview, the transport shows how far in it is and how long is left, a slider to scrub, ±10 seconds, pause and play from the start. Every screen follows, and one turned on (or plugged in again) partway through a video joins it where it is. Each video's tile shows its length, and right-click → **When It Ends** (or the button in the transport) chooses:

- **Loop**: start again (the default, for backgrounds).
- **Stop on the Last Frame**: hold the end.
- **Clear**: take it off, with the media transition.
- **Play the Next One**: the next video or image in the playlist it was started from (or the media bin), then clear after the last.

A video's own sound (a video from the media bin, an outro, a countdown, a slide's video) plays from this computer's speakers or sound card, from the control window, as the Audio layer does; the screens themselves are silent, so it plays whether or not a projector is connected, and only once.

**Muting a video.** To keep a video's sound from playing over your music, right-click it in the media bin ▸ **Mute** (or select several and right-click one). It shows on the screens as before, but its own sound stays off, in recordings too; the music isn't touched. That takes effect at once, even while the video plays, and choosing **Mute** again brings its sound back. A muted video has a crossed-out speaker beside its length, on its tile and (while it's live) under the preview.

**Videos on slides.** Drag a video or image from the media bin onto a slide (or drop an MP4 file straight on it) to give the slide a **media cue**, as in ProPresenter: showing that slide starts the video on the Media layer, and it keeps playing through the next slides until other media or a clear. The slide's thumbnail shows the video behind its words, with a film badge (click it to show it now or take it off). Right-click a slide → **Media**, or the Slide inspector's **Media**, picks one from a list too. A slide whose cue is already playing doesn't restart it; once it has played to its end (or was paused), showing its slide plays it again. Going on to the next slide with the same video doesn't: a background that plays once, set on each slide of a song, holds its last frame.

## Layers

The column on the right of the preview clears one layer each, top to bottom as in ProPresenter (there's no Props layer; Lumen's logo sits in its place). A layer's button lights up while it has something on it, and **✕** clears them all (F1).

Clearing a slide keeps your place, marked with a blue ring: → (or Space, or a clicker) goes on with the next slide, and ← brings the one that was up back. The same goes for a presentation left for a Bible passage. Click a slide to start anywhere else. A song starts from the top once another one, a countdown or an outro has been shown.

| Layer         | What's on it                                                                                      | Clear |
| ------------- | ------------------------------------------------------------------------------------------------- | ----- |
| Audio         | A track from the **Audio** tab, playing from this computer. Clearing fades it out.                | F5    |
| Messages      | A message from the Messages tab                                                                   | F6    |
| Logo          | The logo (Props tab, or a media item's right-click menu)                                          | F4    |
| Announcements | A slide from a presentation that plays on Announcements, with its own background, over the slides | F7    |
| Slide         | The slide, and the background that goes with it                                                   | F2    |
| Media         | An image or video from the media bin, in place of slide backgrounds                               | F3    |
| Video Input   | A camera or capture card, underneath everything                                                   |       |

**Clear Groups** sit under the preview: each clears several layers at once, and lights up while any of them is live. Lumen starts with **Clear Text** (slide, announcements and messages, so the background and music keep going), **Clear All but Audio**, and **Clear Media & Audio**. The gear button, or a right-click there, opens **Clear Groups** to add your own with a name, icon and color, and pick its layers.

**Audio.** The **Audio** tab (music note) holds songs and sound effects. Drop files there or press +, then click one to play it and again to stop (a double-click plays it too). The ↻ button or right-click → **Loop** repeats it. While it plays, the transport under the preview shows the time, a position slider, pause and play from the start. Audio plays from the operator computer's speakers or sound card, as in ProPresenter, and so does a video's own sound.

**Announcements.** Right-click a presentation → **Plays On ▸ Announcements**, or set **Plays On** in the Presentation inspector. Its slides then go on the Announcements layer, over whatever slides are up, with their own theme background. Clicking its slides and pressing the arrow keys while it's selected steps the announcements; the lyrics stay where they are. **Auto-Advance** (right-click, or the inspector) moves any presentation to its next slide every so many seconds, and **Loop** starts it again after the last. Choosing a slide by hand restarts the time.

**Video Input.** In the media bin's sidebar, **Video Inputs ▸ Cameras & Capture** lists webcams, capture cards and virtual cameras (OBS, NDI) once you press **Find Cameras** and allow camera access. Click one to put it live under everything; it replaces slide backgrounds, so slides with transparent themes sit on top of the picture, and media from the media bin covers it. Click it again, or its clear button, to take it down. Each output window opens the camera itself. In the desktop app on a Mac, macOS asks once for camera access.

## The View menu

In the desktop app it's in the menu bar, after Screens; in a browser it's under **More ▸ View**. The shortcuts use the Control key on a Mac too, as ProPresenter's do.

| Item                    | Keys | What it does                                                                                                                                                                |
| ----------------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Show                    | ⌃S   | Show mode                                                                                                                                                                   |
| Presentation Editor     | ⌃E   | Edit mode, for the selected presentation                                                                                                                                    |
| Reflow Editor           | ⌃R   | Reflow, for the selected presentation                                                                                                                                       |
| Bibles                  | ⌃B   | Bible mode                                                                                                                                                                  |
| Continuous Playlist     |      | With a playlist open, Show mode lists all its presentations one after another, each under its own bar, with the playlist's headers between them (on unless turned off here) |
| Slide View ▸ Grid View  |      | Slide thumbnails as they look on screen                                                                                                                                     |
| Slide View ▸ Easy View  |      | Just the words, large, white on black, for reading at a glance                                                                                                              |
| Slide View ▸ Table View |      | A row per slide: number and group, a picture of it, and its words                                                                                                           |

The three views are also the buttons under the slides. In a continuous playlist, clicking a slide shows it and selects its presentation; picking a presentation in the sidebar scrolls to it (and clicking it there again goes back to it), and the same song twice in a playlist lights up only where it was shown from. The list follows the presentation you're working with: announcements that advance by themselves further up don't pull it away. In a browser, ⌃E, ⌃R and ⌃B do nothing while you type in a text field (⌃E is end of line on a Mac); the desktop app's menu takes them everywhere, as ProPresenter's does.

## The Window menu

| Item                  | What it does                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Minimize (⌘M), Zoom   | The window in front                                                                                                                                                                  |
| Fill, Center          | Fills the screen (without going fullscreen), or centres the window on it                                                                                                             |
| Move & Resize ▸       | **Halves** and **Quarters** of the screen; **Arrange** puts the window in front and the next one side by side, one above the other, or four in quarters; **Return to Previous Size** |
| Full Screen Tile ▸    | (Mac) Left or Right of Screen, sharing a full-screen space with another app                                                                                                          |
| Bring All to Front    | Every Lumen window in front of other apps                                                                                                                                            |
| New Windowed Output ▸ | Opens a window showing a screen, listed under Audience and Stage. Move it, resize it, capture it with streaming software; close it when done                                         |
| The windows           | Lumen's windows, the one in front checked; pick one to bring it forward                                                                                                              |

On a Mac, Fill, Center, Move & Resize, Full Screen Tile, Remove Window from Set and the window list are macOS's own (macOS 15 and later), with its keys, as for ProPresenter. On Windows and Linux Lumen does them itself. Lumen's window can't get smaller than 1000 × 640, so a half or a quarter of a small screen is as close as it can get. In the desktop app the same items are under **More ▸ Window**; in a browser, which can't move its own window, that has just New Windowed Output, which opens a pop-up window.

## The Screens menu

In the desktop app it's in the menu bar; in a browser it's under **More ▸ Screens**.

| Item                         | Keys | What it does                                                       |
| ---------------------------- | ---- | ------------------------------------------------------------------ |
| Audience ▸ Enable            | ⌘1   | Audience screens on or off                                         |
| Audience ▸ Live: _look_ ▸    |      | Puts a saved look on the audience screens; the live one is checked |
| Audience ▸ Edit Looks…       | ⇧⌘1  | The Looks window                                                   |
| Stage ▸ Enable               | ⌘2   | Stage screens on or off                                            |
| Stage ▸ Edit Layouts…        | ⌘4   | The stage layout editor                                            |
| Configure Screens…           | ⌥⌘1  | Screen Configuration (see Screens below)                           |
| Start Capture / Stop Capture |      | Records an audience screen to a movie file                         |
| Capture Settings…            |      | What to record, where, and how                                     |

Identify Screens has moved into Screen Configuration and the Looks window (**Enable Identify**), as in ProPresenter.

### Looks

A look says what each audience screen shows: which layers (Messages, Logo, Announcements, Slide, Media, Video Input), the slides in a theme of its own (**Presentation**: a lower third for the livestream screen, say, while the projector keeps the full slide), and a **Mask** that leaves only part of the screen showing (4:3 in the middle, letterbox, lower or upper third, left or right half).

**Edit Looks…** lists **Live** and the **Presets**. Changing Live changes the screens straight away; a preset is changed in the window and kept with **Save**. Double-click a preset (or **Make Live**, or pick it from Screens ▸ Live) to put it on the screens. **+** saves Live as a new preset; right-click a preset to rename, duplicate or delete it. The slider at the bottom is how long layers take to fade in and out when the look changes. Looks are undoable and saved with the library.

### Stage layouts

**Edit Layouts…** (⌘4) opens the layout editor in place of the slides, like Edit mode: the layouts down the left with their objects underneath, the layout on a canvas with rulers, and an inspector on the right.

- The toolbar above the canvas adds objects: **Slide** (current or next slide's text, notes or picture, the group name, the presentation title), **Time** (the clock, the countdown timer, the time left in the live video; when either countdown runs out it shows 0:00 for 5 seconds, then disappears), **Message** (the stage message, shown only while there is one), **Text** and **Shape**.
- Drag an object to move it, or its handles to resize it; the arrow keys nudge it (Shift for 10 pixels), ⌘D duplicates it and Delete removes it. Right-click for Bring to Front and the rest.
- The inspector sets the layout's name, background and size, and each object's position, font, size, weight, color, alignment, label and fill.
- **+** makes a blank layout, a copy of the current one, or one from the templates (Current + Next Text, Lyrics & Notes, Current & Next Slide). Right-click a layout to rename, duplicate or delete it.

Each stage screen shows the layout picked for it in the live panel's **Stage** tab (the first layout until one is picked).

### Capture

**Start Capture** records an audience screen, as it looks under the live look, with Lumen's sound: the Audio layer and the live video's own sound. **Capture Settings…** sets:

- **Preset:** save the settings under a name to switch back to them.
- **Source:** which audience screen.
- **Save To:** Downloads, Documents, Desktop, Movies or another folder (desktop app). A browser downloads the file when the capture stops.
- **Codec:** H.264 and H.265 where the computer can record them (H.264 on a Mac and in Chrome or Edge), or WebM. HAP and ProRes are listed, as in ProPresenter, but need encoders a web view doesn't have.
- **Encoding:** ProPresenter's sizes, frame rates and bit rates, from 360p30 (4 Mbps) to 1080p60 (24 Mbps), or **Custom Encoding…**, where a size of another shape, such as an upright one for a phone, has the whole screen in the middle, on black.
- **Audio ▸ Routing…:** which of Lumen's two channels goes to the recording's left and right (**Auto** is left to left, right to right).

While it records, a red dot with the time shows in the toolbar; click it to stop. Files are named by the time they started ("Lumen Capture 2026-10-27 at 19.05.33.mp4") and never replace another file.

The capture draws the screen itself (backgrounds, the slide, announcements, messages, the logo, a camera, with their fades), so it records what the screen shows, but slide transitions other than dissolves come out as dissolves.

## Screens

Open **Configure Screens…** from the Screens menu (desktop app), the More menu, Settings, a right-click on the Audience or Stage button, or ⌥⌘1 (Ctrl+Alt+1).

- **Audience and Stage.** Each kind has an on/off switch (the same as the toolbar buttons, ⌘1 and ⌘2) and a **+** to add screens. A screen has a name, a 1920×1080 canvas and a **Screen Color** shown behind everything.
- **Mode and Outputs.** The menu under the screen name sets how a screen's outputs work together:
  - **Single:** one output.
  - **Mirror:** every output shows the whole picture, for example a projector and a lobby TV.
  - **Grouped:** the outputs sit side by side (set **Columns** for rows of them) and make one large screen. Two 1920 x 1080 outputs make a 3840 x 1080 screen, and each shows its half.
  - **Edge Blend:** like Grouped, but neighbouring projectors overlap by **Overlap** pixels and fade into each other there. The fade is gamma-corrected (**Gamma**, 2.2 suits most projectors) so the overlap is as bright as the rest of the picture.

  The tiles show each output where it sits, and whether it's showing.

- **Hardware → Output.** The menu matches ProPresenter's:
  - **System:** connected displays, with a thumbnail of how they're arranged.
  - **NDI** and **Syphon:** listed, but not available yet (see the roadmap).
  - **Placeholder:** reserves an output for a display that isn't there yet, at a size you pick. It shows nowhere.
  - **Disconnected: E65-E0:** an assigned display that's unplugged. The output comes back when that display is plugged in again, matched by name and size.

  Lumen also offers **Automatic**, which uses a display other than the one Lumen's controls are on, external screens first. With no other display, turning a screen on shows it in a window. If its display is unplugged (a cable that comes loose), the output waits for one to come back rather than opening over the controls; click **Audience** or **Stage** to see it in a window meanwhile. Displays are listed by the name they report over HDMI or DisplayPort (for example "E65-E0"), with their resolution and refresh rate.

- **Hardware → Output Target.** **Full** fills the display. **2 x 1**, **2 x 2** and **3 x 1** split one display's signal into regions; pick which region the output fills. **Custom** takes a pixel rectangle. This is for multi-display adapters such as a Matrox TripleHead2Go or a Datapath box, which take one wide signal and feed several projectors. Outputs that share a display share one window, each drawn in its region.
- **Video Delay** holds the picture back by up to 120 frames, to line up with a delayed camera feed.
- **Color.** Brightness, contrast, saturation and hue for that output alone, to match a projector to the TVs.
- **Corner Pin.** Drag the corners, or type pixel positions, to straighten a projector that hits the screen at an angle.
- **Alpha Key** (audience). **Fill** sends lyrics, messages and logo without backgrounds; **Key** sends their white silhouette on black. Use a Fill output and a Key output into a video switcher's key input.
- **Identify Screens** puts each screen's name and output on its display. **Test Patterns** shows color bars, an alignment grid, a checkerboard, a gray ramp, white or black on every screen or just one.

**About HDMI.** Computers report a display's name, size, refresh rate and whether it's built in, but not which cable or port it uses, so Lumen can't tell HDMI apart from DisplayPort, USB-C or an adapter. It shows "External (HDMI, DisplayPort, USB-C…)" for every screen that isn't built in. Set the display to extend the desktop, not mirror it, in the computer's display settings, or there is no second screen to send output to. Wireless displays (AirPlay, Miracast) work the same way once they extend the desktop.

**Left alone.** While an output is on (or a capture is recording), Lumen keeps the computer's screens from dimming, going to sleep or starting the screen saver, so a slide can stay up through a whole sermon. Lumen also runs on at full speed while another app covers its controls. Putting the computer to sleep yourself, or closing its lid, still does.

**Browser vs desktop app.** The desktop app opens, moves and closes output windows by itself whenever displays change. A browser closes and updates windows by itself, but can only open them when you click. After a reload, its output windows stay as they are; after a screen is plugged in, click the Audience or Stage button again; it turns orange when outputs are waiting to open. Chrome and Edge can list your displays and open outputs fullscreen on them once you allow it with **Detect Screens**. Firefox and Safari can't, so drag the window to the projector there.

## Importing from ProPresenter

Use **File ▸ Import ▸ File…** (⇧⌘I), the import buttons in the Library and Playlist headers, or drag files onto the sidebar. You can select many files at once. **Import ▸ Library…** brings in a whole ProPresenter library folder as a new library.

| File                                     | What comes across                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.pro` (ProPresenter 7 presentation)     | Title (the file's name, as in ProPresenter's library), groups with their names and colors, slide text (from every text box, top to bottom), slide notes, the selected arrangement, CCLI details (author, publisher, year, song number, "show on screen"), the transition (kind, direction and length), slide labels with their colors, and each slide's text boxes. A slide with one text box in one format becomes a Lumen text slide in that box's place, font, size, color, capitals and alignment (the format most slides use is the presentation's), with raised verse numbers as in Bible mode. A slide with several boxes, or mixed fonts, sizes or colors in a box, is kept laid out as it was, over whatever is behind it, and edits like a PowerPoint slide (double-click it). Backgrounds and media don't import; your Lumen theme supplies them. Text in any language comes in as written, including Russian, Greek, Polish or Japanese from ProPresenter on Windows. |
| `.proplaylist` (ProPresenter 7 playlist) | Each playlist inside (folders included) with its headers and songs in order. Songs come from the copies bundled in the file and import like `.pro` files, using the arrangement the playlist item chose. Media cues and placeholders are skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `.rvbible` (ProPresenter Bible)          | The whole translation, stored on this computer so lookups work offline. Pick it in **Bible** mode and type references in the Bible's language, in Spanish or in English: `Juan 3:16-18`, `Sal 23`, `1 Co 13`, `John 3:16`. A space works for the colon (`Juan 3 16`), a verse's part reads as the verse (`Juan 3:16a`), a book's number can be written as a word (`Primera de Juan 1:9`, `1ra Juan`, `First John`), a book can have its title (`Evangelio de Juan`, `Primera carta a los Corintios`), and a range can be written out (`Juan 3:16 al 18`, `Efesios 2:8, 9`). Manage imported Bibles in Settings.                                                                                                                                                                                                                                                                                                                                                                   |
| `.txt`                                   | Lyrics in the Reflow format below. A line of its own before the first group's name is the title, as **Export ▸ Text…** writes it. So is ProPresenter's `Title: …` line; a file with several makes a song of each.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Songs already in your library (same title and slides) are reused rather than duplicated, so re-importing is safe. To bring one in afresh, as a newer Lumen does it, delete it first. ProPresenter 6 files (`.pro6`) aren't supported yet. Bible text and media stay on the computer; library backups don't include them (a library restored on the same computer finds its media again in Documents ▸ Lumen ▸ Media). Check that your licence covers projecting the translations you import.

## Importing PowerPoint and Keynote

Use **File ▸ Import ▸ PowerPoint or Keynote…**, **Import ▸ File…**, or drag PowerPoint and `.key` files onto the sidebar. They go into the **PowerPoint & Keynote** library (it's made again if you deleted it), whichever library is open.

- **PowerPoint (`.pptx`, `.ppsx`, `.pptm`, `.ppsm`)**, from PowerPoint, Google Slides or Keynote's export, on any computer. Lumen reads the file and draws each slide as a 1920×1080 picture:
  - the slide master's and layout's shapes, and backgrounds (colors, gradients, patterns, pictures);
  - all of PowerPoint's built-in shapes and those drawn by hand, with their fills, lines, arrowheads, shadows and glows; groups; pictures with their crops and color changes, clip art (WMF and EMF) among them;
  - tables in their style, SmartArt, and the pictures of Excel sheets and other embedded objects;
  - text with its fonts, sizes, colors, outlines, highlights, shadows and glows, bullets and numbering, tabs, columns, spacing and alignment, also on its side.

  Animations, videos and charts aren't drawn, nor pictures in the old Mac format (PICT) or, except on a Mac, TIFF. Lumen says so when a presentation has some, and what to do: paste them back in as pictures in PowerPoint. Fonts the computer doesn't have fall back to similar ones (install the presentation's fonts for the closest match). A slide that isn't 16:9 sits in the middle on black.

- **Keynote (`.key`)**, in the Mac desktop app with Keynote installed. Lumen asks Keynote to export the slides as pictures, and a PowerPoint copy to edit them from; the first time, macOS asks whether Lumen may control Keynote (change it later in **System Settings ▸ Privacy & Security ▸ Automation**). Elsewhere, export from Keynote with **File ▸ Export To ▸ PowerPoint** and import that.

Each slide keeps its words (top to bottom), which **Search** finds and the stage display's Current and Next Slide Text show, and its speaker notes as the slide's notes for the stage. PowerPoint's sections become groups; otherwise the slides are in one group. Hidden (skipped) slides are left out. PowerPoint 97–2003 `.ppt` and `.pps` files and ones with a password can't be read; save them as `.pptx`, without a password, first. Presentations imported by an older Lumen keep the pictures it drew: import them again for what newer ones draw better.

### Editing PowerPoint and Keynote slides

Open a slide in **Edit** (double-click it, or the Edit button). Instead of Lumen's text box, the slide's own shapes, pictures and text boxes are there to change:

- **Click** a shape, picture or text box to select it; **drag** it to move (it snaps to the middle of the slide, with a yellow guide; ⌘ or Ctrl moves it freely; arrow keys nudge, Shift by 10; **Center** in the toolbar, right-click menu or inspector centers it), drag the **handles** to resize (Shift, and pictures, keep their shape) and the round handle above to **turn** it (Shift: 15° steps). The slide's design (its master and layout: backgrounds, bands, logos) stays put and can't be selected.
- **Double-click** a text box (or press Return) to type in it. Its fonts, sizes and colors stay as they are; select words and use the size's arrows, **B**, **I**, **U** or a color swatch in the inspector to change just them. Text pasted or dropped from elsewhere takes the look of the words around it. Click outside or press Escape when done.
- The inspector's **Shape** tab has the position, size and angle; Front, Forward, Backward and Back; the text's font, size, color, bold, italic, underline, alignment and vertical alignment (for the whole box); and fill and line colors. With nothing selected it's **Slide Design**, with the slide's background color. A slide kept laid out as it was in ProPresenter has none of its own: it's edited over what the screens show behind it, its media or the presentation's background.
- The buttons above the slide add a **text box**, a **shape** (rectangle, rounded rectangle, oval, triangles, line) or a **picture** (from a file or the media bin).
- Edit's **Cut**, **Copy**, **Paste**, **Duplicate** and **Delete** (and the keys) work on the selected shape, or on the slide when nothing is selected. Right-click a shape for them, and for its order.

Each change is one step to undo, and redraws the slide's picture, so thumbnails, the stage and the screens show it straight away (also while it's live). The slide's words for search and the stage come from its text as it now is.

Slides can be added (**Insert Blank Slide** gives one with the same design), duplicated, deleted, cut, copied and pasted, moved between groups and reordered like any slide; a copied slide takes its PowerPoint file along, so it can be edited in another presentation too. **Reflow** stays off for these presentations, since their slides are pictures rather than text.

Keynote slides are edited from Keynote's PowerPoint copy, so a slide may look slightly different from Keynote's own picture once it's changed. Keynote presentations imported before editing came in have no PowerPoint copy yet: Edit offers **Make Editable with Keynote** (Mac, with Keynote).

## Bible

Click **Bible** in the toolbar. The slides area turns into ProPresenter's Bible view; the library, playlist and live panel stay where they are.

- **Passage:** type a reference (`Génesis 25:30-34`, `Jn 3:16`, `Juan 3:16,18`, `Psalm 23`; a Bible's name copied along with it, as in `Juan 3:16 RVR1960`, is passed over), or pick **Book › Chapter › Verse** from the menu beside it. **Whole chapter** is at the top of each chapter's verses. **Search** finds the verses containing every word you type (from two letters: `fe`), with or without accents, commas and apostrophes, and says how many there are; scroll the list to see them all. Verses with the words just as you typed them come first, then those with the words anywhere, then those with longer words (`salva` finds “salvación”). It searches the Bibles on this computer, not the online ones.
- **Translation, Verse, Reference:** the first menu picks the translation. **Verse** and **Reference** pick which box of the template each goes into (each option shows a thumbnail of where that box sits), or **None**. **+** adds a second or third translation, lined up verse by verse, for bilingual services. **License** shows the translation's terms. Verses that a Bible joins in one (`6-7`) come up for any of their numbers, and are shown beside each of the same verses in a Bible that has them apart.
- **Slides:** one per verse, in the template, labelled like `Génesis 25:30`. Click one to show it, or press <kbd>→</kbd> or <kbd>Space</kbd> (right after <kbd>Return</kbd> in the passage field, too); <kbd>→</kbd> and <kbd>←</kbd> then step through the verses. Typing the next reference doesn't change what's on screen until you show one of its slides. Looked up again with more verses, a passage goes on from the verse that's on screen. **‹ Verse** and **Verse ›** move to the verse before or after the passage.
- **Options › Slide Options:** **Show Verse Numbers** (as small superscripts), **Break on New Verse** (off: fill each slide with as many verses as fit), **Display Translation** (add the abbreviation to references), and where references go: **Verse References** (each slide its own verses), **Passage Each** (the whole passage on every slide), **Passage Last** or **No Reference**. **Theme** picks the template, **Edit…** opens it, and **Save Library** is where saved passages go. **Options › Bibles** imports and removes Bibles.
- **Save As…:** save the passage as a presentation (name it and pick a library), **Copy to Selected Presentation** (append it to the presentation selected in the library, such as a sermon), or **Save to Playlist ›**.

**The verse template.** The **Bible** theme matches ProPresenter's: the verse in a **Verse** box in the middle (Copperplate) and the reference in its own **Reference** box at the bottom right, on a transparent background. Any theme can have that second box: in the theme editor, under **Text boxes**, name the main box and turn on **Caption box** to give captions their own position, font, size, color and alignment. Saved Bible slides keep the reference as the slide's caption (`~ Génesis 25:30` in Reflow), so they display in that box wherever they're shown.

**Two Bibles come with Lumen**, one in English and one in Spanish, with nothing to import and no need of the internet: pick them from the translation menu. Side by side, they line up verse by verse. As in imported Bibles, the Psalms' titles are left out, as are the notes printed after Paul's letters.

**The King James Version** is the one Bible mode opens with, until you pick or import another. It's in the public domain (printing it in the United Kingdom takes the Crown's permission). Its text is the usual one of 1769, each word, capital and mark as most of six electronic copies have it (among them [eBible.org](https://ebible.org)'s, [CrossWire](https://crosswire.org)'s, [Project Gutenberg](https://www.gutenberg.org)'s and the Cambridge edition), so a slip in one of them isn't here. The words that print has in italics are like the others.

**The Reina-Valera 1909** is in the public domain too. Its text is [eBible.org](https://ebible.org)'s, read against a second copy typed separately, and keeps the spelling of its time (`á Dios`, `fué`). Its verses have the numbers today's Bibles give them, so it lines up with an English one beside it; in a few chapters the 1909 print has its own (its Job 39:1 is 38:39 here). Chapters open in ordinary letters (`En el principio`, not `EN el principio`). The Reina-Valera 1960 is under copyright, so it can't come with Lumen: import it from ProPresenter.

Translations online (WEB, ASV, BBE, YLT, Darby) are in English, need the internet and work with the same menus, using standard chapter and verse counts. When one doesn't answer, the Bibles on this computer beside it are shown without waiting for it, and after 8 seconds Lumen gives up and says so.

**The verse of the day.** Each time Lumen opens, it shows a well-known passage, picked at random, from one Bible or from two side by side. It stays until it's closed, with **Close**, the ✕, <kbd>Return</kbd> or <kbd>Esc</kbd>, and it's only on the operator's window, never on the screens. **Settings ▸ Verse of the Day** turns it on or off, picks the **Bible** and the **Second Bible**, and has **Show One Now**. Until you pick, it reads from the translations Bible mode is set to. No passage comes round again until all of them have been shown, and with two Bibles it keeps to those both have under the same numbers, so the two always match (some Bibles number the Psalms differently). If Bible mode is set to an online Bible and there's no internet, Lumen just opens. The passages are listed at the top of `src/verseOfDay.ts`.

## Fonts

Every font menu lists the system fonts, the fonts bundled with Lumen, and any you have added, plus **Font installed on this computer…** to use any other installed font by name.

- **Copperplate** (the ProPresenter favourite) is a commercial font, so it can't ship inside Lumen. Lumen uses the copy on the computer instead: every Mac has Copperplate, and Windows with Microsoft Office has Copperplate Gothic. Where neither is installed, Lumen shows **Cinzel**, a free font bundled with the app that likewise sets lowercase letters as small capitals. Slides imported from ProPresenter and PowerPoint do the same. Settings → Fonts says which one this computer is using. There's also a ready-made **Copperplate** theme.
- **Add font files** you're licensed to use (`.ttf`, `.otf`, `.woff`, `.woff2`, or `.ttc` collections) in Settings → Fonts, or with **Add font file…** in any font menu. They're stored on the computer and load in the audience and stage windows too.
- **Imported ProPresenter songs keep their font**, size, color and alignment. Songs set in Copperplate also get the Copperplate theme.

To bundle another open-licensed font in the code, install it from [Fontsource](https://fontsource.org) (for example `npm install @fontsource/montserrat`), import its CSS in `src/main.tsx` next to Cinzel, and add an entry to `BUNDLED_FONTS` in `src/fonts.ts`.

## Writing lyrics

```text
[Verse 1]
Amazing grace! How sweet the sound
That saved a wretch like me!

I once was lost, but now am found;
Was blind, but now I see.
> Band drops out here

[Chorus]
...

[Verse 2]
...

[Chorus]
```

| Syntax                           | Meaning                                                                                                                                            |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[Name]`                         | Starts a group. Its color comes from the name.                                                                                                     |
| blank line                       | Starts a new slide                                                                                                                                 |
| `[Name]` with nothing under it   | Repeats an earlier group in the arrangement                                                                                                        |
| `~ text`                         | Caption under the slide, such as a scripture reference                                                                                             |
| `> text`                         | Note shown only on the stage display                                                                                                               |
| `--- Not in the arrangement ---` | Groups under it are kept but not played. Reflow writes it above the groups a ProPresenter arrangement left out; move one above it to play it there |

Lyrics pasted into Reflow from SongSelect or a song site have their section names (`Verse 1`, `Coro`, on lines of their own) made into groups, and SongSelect's footer (CCLI number, writers, ©) put in the song's details, as **Import Text** does. A title and writers above the first verse's name are kept apart from the verse, as a group called Title, and text from ProPresenter says which its title is (`Title: …`, with `Author:`, `Copyright:` and `CCLI:` under it): those go in the details too. A slide kept laid out as it was in ProPresenter (several text boxes, or mixed fonts or colors) shows its words in Reflow; changed there, they go into its boxes with their formatting kept, and one Undo takes back the change.

## Keyboard

| Key                            | Action                                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `→` `Space` `PgDn`             | Next slide (after a clear, the one after the slide that was up)                                                                                                                                                  |
| `←` `PgUp`                     | Previous slide (after a clear, the slide that was up)                                                                                                                                                            |
| `↓` / `↑`                      | The slide directly below / above the one on screen in the grid (the next / previous in Table View). With a library or playlist list clicked (its selection is pink then, grey otherwise), the item below / above |
| `C`, `V`, `B`, …               | Jump to the next group starting with that letter                                                                                                                                                                 |
| `F1`                           | Clear all                                                                                                                                                                                                        |
| `F2` / `F3` / `F4`             | Clear slide / media / logo                                                                                                                                                                                       |
| `F5` / `F6` / `F7`             | Clear audio / messages / announcements                                                                                                                                                                           |
| `F12`                          | Clear to logo: everything off but the logo                                                                                                                                                                       |
| `⌘←` / `⌘→`                    | Previous / next background from the media bin (its playlist, if it was started from one)                                                                                                                         |
| `⇧⌘N`                          | New slide                                                                                                                                                                                                        |
| `⌘L` / `⇧⌘L` / `⌥⌘L`           | Show the triggered presentation / announcement; reveal the selected presentation in its library                                                                                                                  |
| `⌘0`                           | Show the selected slide on the stage screens only                                                                                                                                                                |
| `⌘1` / `⌘2` (Ctrl on Windows)  | Audience / Stage screens on or off (browsers may keep these for switching tabs)                                                                                                                                  |
| `⌥⌘1` (Ctrl+Alt+1)             | Configure Screens                                                                                                                                                                                                |
| `⇧⌘1` (Ctrl+Shift+1)           | Edit Looks                                                                                                                                                                                                       |
| `⌘4` (Ctrl+4)                  | Edit stage layouts                                                                                                                                                                                               |
| `⌃S` / `⌃E` / `⌃R` / `⌃B`      | Show / Presentation Editor / Reflow Editor / Bibles (Control on a Mac too)                                                                                                                                       |
| `⌘Z` / `⇧⌘Z` (Ctrl+Z / Ctrl+Y) | Undo / redo                                                                                                                                                                                                      |
| `⌘X` `⌘C` `⌘V` `⌘D` (Ctrl)     | Cut, copy, paste, duplicate the selected slides (any mode)                                                                                                                                                       |
| `⌘A` / `⇧⌘A`                   | Select all / deselect all slides                                                                                                                                                                                 |
| `⌥⇧⌘V`                         | Paste and match style                                                                                                                                                                                            |
| `⌘F`                           | Search                                                                                                                                                                                                           |
| `⌘N` (Ctrl+N)                  | New presentation (in a browser, only where the browser lets the key through)                                                                                                                                     |
| `⇧⌘I` (Ctrl+Shift+I)           | Import a file                                                                                                                                                                                                    |
| `Delete` / `⌫`                 | Delete the selected slides, presentation, playlist item, or library                                                                                                                                              |
| `⌥⌘C` / `⌥⌘V` (Ctrl+Alt+C/V)   | Copy / paste the selected slides' text style                                                                                                                                                                     |

Clickers that send arrow keys or Page Up/Down work out of the box. In Edit mode, the arrow keys nudge the selected text box (Shift for 10px), Enter starts typing, and Escape deselects. A new slide opens with its text box selected, its eight handles showing, and takes the Text Style of the slide it's added after (the last slide, for the + under the slides), so it matches the rest of the song. In the Text inspector, **Apply to All Slides** gives every slide the Text Style of the slide you're on, and **Reset to Theme** puts that slide back to the theme's look. Dragging a text box snaps it to the middle of the slide, with a yellow guide line while it's there (hold ⌘ or Ctrl to move it freely); the **Center** button in the floating toolbar, right-click ▸ **Center on Slide**, and **Center / Horizontally / Vertically** under Position in the Text inspector put it in the middle.

## How it works

```
src/
  types.ts         data model: presentations, themes, playlists, live state, output frame
  store.ts         Zustand store: library, playlists, slide editing, live control, timer (saved to localStorage)
  lyrics.ts        text ⇄ groups/slides/arrangement parser
  steadyTimer.ts   timers (fades, recording, timed slides) that keep their pace while Lumen's window is covered or minimized
  typing.ts        words being typed on a slide, kept until they're in the library: Lumen may quit first
  resume.ts        what's live, kept for the window's page: if it has to start again, it goes on from there and the screens stay up
  backups.ts       automatic backups: a file a day in Documents ▸ Lumen ▸ Backups, listing them, bringing one back
  history.ts       undo and redo: each store action is a step, typing joins into one, names for the Edit menu
  slideOps.ts      slide and group edits shared by menus, inspector and keys: assign a group, paste a text style, transitions
  transitions.ts   transition kinds, which one a slide uses, labels, mapping ProPresenter's effects
  labels.ts        group presets and slide labels
  layers.ts        the layers in clear-column order, clearing them, and the default Clear Groups
  heic.ts          recognising HEIC photos and converting them to JPEG (natively, or with libheif), and TIFF pictures on a Mac
  pictures.ts      opening pictures to draw on a canvas, a few at a time (a photo takes some 50 MB opened), and saving a canvas as one
  playable.ts      whether this computer can show a picture and play a video or a song, and what to say when it can't
  thumbnails.ts    small copies of images, videos and slides' pictures, for the media bin, the slide list and the preview
  metafile/        the clip art of old Windows programs (WMF, EMF and EMF+), which no web view shows: reading its drawing commands
                   (wmf.ts, emf.ts, emfplus.ts) and carrying them out at the size it's shown (gdi.ts, plusPaint.ts, surface.ts)
  lineBreaks.ts    where a line of text may break and the order its words are drawn in, for text drawn on a canvas:
                   between words, in Chinese, Japanese and Korean, and from the right in Hebrew and Arabic
  volume.ts        how loud a video or track plays, before and after the capture takes its sound
  theme.ts         theme → presentation → slide formatting, backgrounds, copyright line
  fonts.ts         font menus, Copperplate fallback chain, reading font files, loading added fonts
  bible.ts         Bibles, imported, built in and online: storage, reference parsing (local + English book names), lookups
  bibles/          the text of the King James Version and the Reina-Valera 1909, a verse on each line
  bibleSlides.ts   Bible mode's slides: verses into the template's boxes, references, verse numbers, parallel translations
  verseOfDay.ts    the verse of the day: its passages, picking and reading one, showing it as Lumen opens
  versification.ts chapter and verse counts of the 66 books, for the online translations and the built-in ones
  commands.ts      new presentation, file import (ProPresenter files, lyrics, Bibles, slideshows and Lumen's own)
  slideshows.ts    PowerPoint and Keynote presentations: their slides' words, the files they keep, which file a slide edits from
  slideshowImport.ts  importing them: drawing PowerPoint slides, having Keynote export its slides, the library
  deck.ts          Lumen's model of a PowerPoint deck: shapes, pictures and text, resolved from masters and layouts
  deckFile.ts      opening a PowerPoint file bit by bit: what its slides say, then each picture when a slide with it is drawn
  deckRender.ts    draws a deck's slides onto a canvas (shapes, gradients, pictures, shadows, wrapped text, bullets)
  deckShapes.ts    PowerPoint's shapes worked out from their formulas (the built-in ones are in presetShapes.json)
  deckNumbers.ts   the numbers of automatically numbered lists
  deckEdit.ts      editing a deck slide: hit-testing, moving, resizing and turning, restacking, new shapes, text formatting
  deckSlides.ts    a slide's model to edit (saved, or from its PowerPoint file), saving it and redrawing its picture
  deckTextDom.ts   a text box as HTML for typing in it, and back
  fileFormats.ts   Lumen's export files (.lumen, .lumenbundle, .lumenplaylist, .lumenthemes): writing, reading, importing
  zip.ts           reading Lumen's files and PowerPoint's, which are zipped, without holding them whole
  slideImages.ts   drawing slides onto a canvas for Export ▸ Slide Images
  looks.ts         looks: which layers each audience screen shows, its theme and mask
  stageLayouts.ts  stage layouts: the kinds of object, the templates, moving and resizing
  updates.ts       the Update button's state: checking at start-up and every six hours, installing
  capture.ts       Screens ▸ Capture: drawing an audience screen onto a canvas, its sound, recording to a file
  import/          readers for ProPresenter .pro (protobuf + RTF), .proplaylist and .rvbible (zip of USX books),
                   PowerPoint .pptx (pptx.ts, with its colors, fills and lines in pptxStyle.ts, text in pptxText.ts, tables
                   in pptxTable.ts, symbol fonts' characters in symbols.ts, and a small XML reader in xml.ts),
                   the encodings of text from before Unicode (charsets.ts),
                   and a zip reader that tolerates ProPresenter's Zip64 layout
  frame.ts         derives the OutputFrame from the store
  sync.ts          sends frames from the operator window to output windows (desktop app events or BroadcastChannel)
  desktop.ts       connects the shared code to the desktop app (window.lumenDesktop)
  liveFrame.ts     pushes each new frame to output windows and the operator's monitor
  media.ts         IndexedDB storage for images and videos
  mediaFiles.ts  the media's files in Documents ▸ Lumen follow the library: renamed with their items, out of Media ▸ Assets when those are deleted (back with Undo, and to the Trash at the next launch), and found there again for a restored library
  mime.ts          what kind of file a media file is, by its name
  screens.ts       screen setup: matching outputs to displays, corner pin and color math
  outputs.ts       display detection and hot-plug, opening and closing output windows (desktop app windows or browser popups)
  components/
    ControlApp     window layout per mode and keyboard shortcuts
    fileCommands   the File menu: New, Import and Export, saving through the desktop app or downloads
    presentationCommands  the Presentation menu: its commands, function keys and desktop menu state
    UpdateDialog   the Update button's window: what's new, Install and Restart, an optional token
    windowCommands the Window menu: New Windowed Output, and More ▸ Window
    viewCommands   the View menu: modes, Continuous Playlist and Slide View, their keys and desktop menu state
    screensCommands  the Screens menu: its commands and keys, and the desktop menu's checkmarks and looks
    LooksDialog    the Looks window (Edit Looks…)
    StageLayoutsEditor  the stage layout editor (Edit Layouts…)
    CaptureDialog  Capture Settings, and the capture's time
    editCommands   the Edit menu: what each command does in a text field, a list or the selected slides; its keys;
                   keeping the desktop menu's items on and off
    FileDialogs    Text from Clipboard, Export Slide Images and Export Themes windows
    Ask            Lumen's own confirm, prompt and alert boxes (the desktop web view has none)
    deleting       deleting each kind of thing: what it asks, and the Delete key's notes
    Toolbar        ProPresenter-style toolbar with Search / Text / Theme popovers and the More menu
    Sidebar        Library and Playlist collections with their items
    ShowView       slides in Grid, Easy or Table View, and the continuous playlist
    slideSelection ⌘-click and ⇧-click on slides, and which ones the commands work on
    listPlace      where Show's and Bible mode's lists of slides scroll: to what's picked or brought on screen, and no more
    MediaBin       media sidebar (media, playlists, video inputs) and bin, importing with a playability check
    MediaClock     keeps time for the live video in the operator window: transport and what happens at its end
    LivePanel      preview, clear column, transport, Audio / Timers / Stage / Messages / Props
    ClearGroups    the Clear Groups row and its window
    AudioTab, AudioPlayer  the audio bin, its playlists and Audio Library, and the player for the Audio layer (with its fade-out)
    EditView       slide outline, canvas editor with rulers, inspector
    DeckEditor     Edit mode for PowerPoint and Keynote slides: their shapes on a canvas, typing in place, the Shape inspector
    ReflowView     lyrics text editor
    Canvas         1920×1080 canvas, auto-fitting text, layered output, transitions
    ScreenConfig   Screen Configuration window
    MenuSelect     ProPresenter-style pop-up menus (checkmarks, headers, submenus, thumbnails)
    ContextMenu    right-click menus and small floating panels (name and color, transition picker)
    menus          what each right-click menu offers
    TransitionPicker  transition panel (Slide / Group / Presentation / Global / Media tabs) with a live preview,
                   and the buttons that open it
    Guard          keeps an error while drawing in its own part of the window: a message and Try Again there, the rest as it was
    ScreenHostApp  output window (#/screen): every output on one display, each in its region, with its share of a
                   grouped screen, edge blend, delay, color, corner pin, identify and test patterns.
                   #/output and #/stage show the first audience or stage screen, e.g. as a browser source in OBS
    StageView      a stage screen: its layout's objects
    BibleView      Bible mode: passage, translations, Verse/Reference boxes, options, slides, Save As
    VerseOfDay     the verse of the day's window, and Settings ▸ Verse of the Day
    ThemeEditor, Dialogs
src-tauri/          the desktop app (Tauri, Rust)
  src/displays.rs  display list with real names (macOS: from AppKit), hot-plug watcher
  src/outputs.rs   output windows: one fullscreen per display, or a window per output without one
  src/camera.rs    lets the web views open cameras (Video Input)
  src/awake.rs     keeps the computer's screens on while an output is on or a capture is recording
  src/media_server.rs  plays media files to Lumen's own windows, on several ports (a web view opens six connections to each)
  src/deleted.rs   sets the files of deleted media aside, puts them back, and moves them to the Trash or Recycle Bin
  src/menu.rs      menu bar: File (New, Import, Export), and where the other menus go
  src/view.rs      the View menu
  src/updates.rs   the Update button: finding a newer release (with a GitHub token, if given), installing it
  src/window.rs    the Window menu: moving and arranging windows, New Windowed Output, the window list
  src/screens.rs   the Screens menu, with the looks listed under Live
  src/capture.rs   capture files: Save To's folders, writing the recording as it comes
  src/startup.rs   Settings ▸ Startup: opening Lumen at login (tauri-plugin-autostart)
  src/keynote.rs   Keynote files (macOS): has Keynote export the slides as pictures and a PowerPoint copy, with their words and notes
  src/presentation.rs  the Presentation menu, with the operator's clear groups listed in Clear Groups
  src/edit.rs      the Edit menu: its items on and off, Undo and Redo named after the next step, macOS's own
                   Spelling and Grammar and Transformations, and Edit's commands for a Save or Open panel in front
  src/files.rs     Open and Save panels, the slide-image folder, and the clipboard, for the File menu
  icons/           the app's icon (the Projector), in each size the Mac and Windows apps need
design/icons/      the icon's .svg sources
public/icons/      the browser tab and home-screen icons
```

The operator window owns all state. Every change produces an `OutputFrame`, a self-contained description of what each screen should show, which goes to the output windows (as desktop app events, or over `BroadcastChannel` in a browser). Output windows hold no library data. They render the frame and load media from the IndexedDB they share with the operator window. Every view renders onto the same fixed 1920×1080 canvas and scales it, so text wraps the same way in thumbnails, the monitor and the projector. Pictures in thumbnails and the monitor are small copies, made once and kept: a web view may decode a photo at its full size, some 50 MB, however small it's shown.

## Third-party code

HEIC photos are decoded with [libheif](https://github.com/strukturag/libheif), through [heic-to](https://github.com/hoppergee/heic-to), both under the LGPL 3.0. They're built into a file of their own (`dist/assets/heic-to-*.js`) that loads only when a HEIC photo is added, and can be replaced with another build of the same library. Cinzel is under the SIL Open Font License. The texts of the King James Version and the Reina-Valera 1909 are in the public domain (see Bible above). The color picker is [react-colorful](https://github.com/omgovich/react-colorful) (MIT).

## Roadmap ideas

- Multiple arrangements per song
- More objects in Edit (extra text boxes, shapes, images), and slide builds
- Slide hotkeys
- Audio bin and video playback with sound and transport controls
- Remote control from a phone over WebSocket
- NDI and Syphon outputs (listed in Screen Configuration's Output menu), or capture-card output for livestreams
- Import ProPresenter 6, media bundled in playlists, OpenLP, OpenSong, CCLI SongSelect and Planning Center
- Export to ProPresenter's own `.pro` format
- CCLI usage reporting
- Signed and notarized installers, and automatic updates
