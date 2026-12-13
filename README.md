# WS500 Util · Web 1.4.3

[Open the editor](https://ws500.nfbr.net/) · [Read the user guide](https://ws500.nfbr.net/guide.html) · [Download current source](https://ws500.nfbr.net/ws500-source.zip)

An independent browser editor for Wakespeed WS500 and WS500 Pro configuration files.
Open a local file, inspect settings, check a configuration and prepare transfer instructions.
Files stay in your browser. The editor never connects directly to the regulator.

On wide displays, file actions sit beside the filename. On smaller screens,
tap the arrows above the fields to move one section at a time or use the picker
to jump to a section. Scroll to the top for file actions.

## Review and recovery

Modified fields stay highlighted until saved. Review the before and after values
before writing changed text configurations. Choose **Download original** in
Summary or during review to keep the input file, including an imported log or
JSON file. Save this backup before closing the tab. It may contain passwords.

## Moving from the desktop edition

The desktop edition is retired. Keep your original configuration files.
Open a copy of an existing text file with **Open** in the browser editor.
Review the system voltage, run **Summary → Check configuration**, then use
**Save as** or **Download**. Verify the saved file before use.
There is no need to install the old program or convert your files.

## Source releases

Each release contains the editable web source, configuration data, build script,
licence and notices. See [SOURCE.md](SOURCE.md) to build and serve it locally.
Python is needed only for building or running a local server.
The published editor requires a browser.

## Compatibility and safety

The editor targets the [Wakespeed Communications and Configuration Guide v2.6.1](https://www.wakespeed.com/wp-content/uploads/Wakespeed-Communications-and-Configuration-Guide-v2.6.1-1.pdf).
The manufacturer hosts the manual. This project is independent of Wakespeed and
Dragonfly Energy. Their trademarks belong to their respective owners.
JSON conversion is experimental. Check every setting against your actual hardware.
Incorrect settings can damage equipment or cause a fire.

Project software is licensed under [GPL-3.0-or-later](LICENSE), without warranty.
The demo uses settings from the author's vessel. See [NOTICE.txt](app/NOTICE.txt)
for technical sources and project notices.
