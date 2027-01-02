#!/bin/bash
# Opens Full Disk Access settings, then checks whether the terminal can read the Messages database (for the RTI one-time codes).
DB="$HOME/Library/Messages/chat.db"
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
echo "In the window that opened: add your Terminal app (Terminal, iTerm, or the app you run node from) to Full Disk Access, switch it on, then quit and reopen the terminal."
read -r -p "Press Enter when done, to check access..."
if sqlite3 -readonly "$DB" "select count(*) from message;" >/dev/null 2>&1; then
  echo "OK: Messages can be read."
else
  echo "Still blocked: the terminal is not allowed yet (restart the terminal after changing the setting)."
  exit 1
fi
