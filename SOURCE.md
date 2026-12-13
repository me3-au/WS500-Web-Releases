# WS500 Util browser source

Copyright © 2026 Paul (nfbr.net). The project software is free software under
the GNU General Public License, version 3 or any later version. You can use,
study, modify and redistribute it under those terms. It comes without warranty.
See LICENSE for the full text and app/NOTICE.txt for compatibility information,
trademarks and the provenance of the demonstration settings.

This archive contains the editable modules, HTML and CSS in site/, the matching
data files in app/, and the build script. REVISION records the web commit or
`local` for a development build. No Git access or package installation is required.

Extract the archive. From its root, with Python 3.10 or later, run

```sh
python build.py
python -m http.server 8765 --bind 127.0.0.1 --directory _site
```

Open http://127.0.0.1:8765/ in a browser. Stop the server with Ctrl+C.
For another build, pass a fresh directory with `--output` and serve that directory.
After editing the source, use `--revision local` or your own Git commit ID.
The builder appends a cache identifier to module and stylesheet references.
It writes the app, licence, notices and source archive together. No manual,
firmware, private configurations or server credentials are needed to build it.
