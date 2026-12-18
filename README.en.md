[简体中文](README.md) | **English**

# VideoTracker

A browser extension for Microsoft Edge and Google Chrome that records the current episode and playback position of TV series and anime, then synchronizes watch history across devices.

**Microsoft Edge Add-ons:** [Install VideoTracker](https://microsoftedge.microsoft.com/addons/detail/%E5%89%A7%E8%BF%B9-videotracker/edpemnlileelclgelhbgjdlglhbeffjb)

## Features

- Automatically detects HTML5 videos, show titles, episode labels, and playback time, including players inside iframes.
- Bilibili seasons are tracked separately by season ID, with the current episode number and that season's total episode count read from the page.
- The extension popup includes Current Video and Tracked Shows tabs for starting or stopping tracking, searching saved shows, and syncing immediately.
- Start or stop tracking the current episode with one click.
- Reopening a saved show in a new tab or after restarting the browser automatically resumes tracking. A show explicitly stopped by the user is not resumed automatically.
- Automatically saves playback position and updates the record when the episode changes.
- Records the highest episode ever watched for each show and displays the latest episode found on the site in both the popup and management page.
- While the browser is running, checks tracked shows for new episodes every hour and shows a New tag plus a `NEW` badge on the extension icon.
- Shows a Failed to get episode count marker when detection is unreliable. Visiting a tracked show's watch page automatically re-parses the rendered page to correct the latest episode without a separate check URL.
- Treats an episode as complete after 80% of the video has played naturally, so ending credits can be skipped. Seeking directly to the end is not treated as natural completion.
- Filters common ad overlays, short Tencent Video ads, source changes, and abnormal durations. Ad playback does not overwrite content progress.
- The management page shows the playback position, total duration, progress, watch time, and completion status for every episode.
- The Watch button on each card opens the next episode after the last watched episode when newer episodes are available, rather than skipping ahead to the latest episode; otherwise it opens the most recent unfinished episode and resumes three seconds before the saved position. If the saved position is still inside the opening-skip window, the opening-skip countdown is triggered instead. If a site blocks automatic positioning, the page still opens normally.
- Supports skipping the opening and ending: defaults are 120 seconds for both the opening and ending. Change global defaults in Settings or override them per show; set 0 to disable. Before each skip, a 5-second countdown with a Cancel button appears; cancelling leaves playback unchanged. Show details can estimate the ending skip from recent episode history.
- Tracking List and Devices are separate management views. Language and network-information controls are available in the header.
- Tracking List uses a card grid with Tracking List, Favorites, Completed, and Shelved categories. A completed show returns to Tracking List automatically when a new episode is detected.
- Tracking List cards can be sorted by name, watch time, or updated time in ascending or descending order. Every card shows its last watched time and updated time, and a show with all of its episode records can be deleted directly from its card.
- Episode records store the viewing device name, browser, operating system, LAN IP, and public IP.
- Supports Chinese and English interfaces and follows the browser language by default.
- LAN and public IP collection is disabled by default and must be enabled explicitly from the management page header.
- Supports manual editing of show titles, episode labels, device names, and episode detection behavior.
- Supports deleting a complete show or an individual episode record.
- Supports favorites, shelving, and manual completion, with automatic reopening when a new episode appears.
- Saves complete records locally and synchronizes them through the current browser account.
- Merges playback progress separately from favorite, shelved, and completed status so progress updates and status changes from different devices do not overwrite each other.
- Supports manual synchronization and shows whether local and cloud storage are aligned.
- Supports JSON backup export and import.
- When playback position regresses or an older episode is selected, the change must persist for at least one minute before it is saved, preventing player loading or automatic jumps from overwriting records.

## Installation

### Microsoft Edge

Install from [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/%E5%89%A7%E8%BF%B9-videotracker/edpemnlileelclgelhbgjdlglhbeffjb).

Developer installation:

1. Open `edge://extensions/`.
2. Enable Developer mode.
3. Click Load unpacked and select the project directory.

### Google Chrome

1. Open `chrome://extensions/`.
2. Enable Developer mode.
3. Click Load unpacked and select the project directory.

Keep one installed copy of the extension. To update it, click Reload instead of installing duplicate copies from different directories.

## Usage

### Start Tracking

1. Open a video playback page and start playback.
2. Click the VideoTracker icon in the browser toolbar.
3. Review the detected show title and episode label, and edit them if needed.
4. Click Start Tracking.
5. The extension saves the current episode and playback position during playback.

### Manage Tracking List

1. Click the list icon in the top-right corner of the extension popup.
2. Review the watched episode, total episodes, last watched time, and updated time on each Tracking List card.
3. Open a card for its standalone detail view with the highest watched episode, latest episode found on the site, playback position, total duration, progress, and viewing device.
4. Filter episode records in the detail view with All, Watching, and Completed.
5. Use Watch on a card to continue playback, or to open the next episode when the last watched episode is complete (for example, after finishing episode 190 when episode 194 is available, it opens episode 191).
6. Use the heart to add a show to Favorites and the cracked heart to move it to Shelved; click either again or use Undo in the toast to reverse the action.
7. Use the circle check to mark a show Completed. Use Undo or click it again to reopen the show; a newly detected episode also reopens it automatically.
8. Open, delete, or remove individual episode records and delete a complete show from its detail view.

### Check for New Episodes

1. Keep the browser running. The extension checks tracked shows after installation, when the browser starts, and once per hour afterward.
2. You do not need to open the popup or management page. When a new episode is found, the tracked list shows New and the extension icon shows a `NEW` badge.
3. The latest episode number only moves upward and will not regress because a page temporarily displays older content.
4. Some sites render episode lists with JavaScript, block background requests, or require additional verification. In those cases the check may fail; the management page shows the reason while keeping the previously detected latest episode.
5. Background checks cannot run while the browser is completely closed.

### Synchronization

1. Sign in to the same Edge or Chrome account on each device.
2. Enable browser synchronization.
3. Click Sync Now in the management page or the top-right corner of the extension popup.
4. When Local and cloud are aligned is displayed, local records and synchronized storage are consistent.

### Device Names

1. Open Devices at the top of the management page.
2. Edit a device name directly.
3. Updated names synchronize to other devices.

### Display Settings

1. Use the language menu in the top-right corner of the management page to switch between Chinese and English.
2. Use the Network information toggle in the top-right corner to control LAN and public IP collection.

### Backup

- Click Export backup to save all current shows and episode records.
- Click Import backup and select a previously exported JSON file. Records are merged by update time.
