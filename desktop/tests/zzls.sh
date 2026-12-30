sw_vers
D=$(mktemp -d); printf '\0' > $D/a.dcm
ask() { osascript -l JavaScript -e "ObjC.import('AppKit');ObjC.import('CoreServices'); const u=\$.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(\$.NSURL.fileURLWithPath('$D/a.dcm')); u.isNil()?'none':ObjC.unwrap(u.path)"; }
dialogs() { osascript -e 'tell application "System Events"' -e 'set r to ""' -e 'repeat with p in (every process whose (count of windows) > 0)' -e 'set r to r & (name of p) & ": " & (count of windows of p) & "; "' -e 'end repeat' -e 'return r' -e 'end tell'; for p in CoreServicesUIAgent UserNotificationCenter; do osascript -e "tell application \"System Events\" to tell process \"$p\" to get {name of every button of window 1, value of every static text of window 1}" 2>&1 | head -3; done; }
echo "LS start: $(ask)"
for n in 1 2; do
  id=$([ $n = 1 ] && echo com.apple.TextEdit || echo app.quickdicom.planning)
  ( time osascript -l JavaScript -e "ObjC.import('CoreServices'); \$.LSSetDefaultRoleHandlerForContentType(\$('org.nema.dicom'), 0xffffffff, \$('$id'))" ) > $D/out$n 2>&1 &
  for i in 1 2 3 4 5 6; do sleep 2; echo "LS $id +$((i*2))s: $(ask)"; done
  echo "LS returned: $(cat $D/out$n | tr '\n' ' ')"; echo "LS dialogs: $(dialogs 2>&1 | tr '\n' ' ')"
done
# the newer way
( osascript -l JavaScript -e "ObjC.import('AppKit');ObjC.import('UniformTypeIdentifiers'); const ws=\$.NSWorkspace.sharedWorkspace; const t=\$.UTType.typeWithIdentifier('org.nema.dicom'); let m='waiting'; ws.setDefaultApplicationAtURLToOpenContentTypeCompletionHandler(\$.NSURL.fileURLWithPath('/System/Applications/TextEdit.app'), t, \$()); \$.NSRunLoop.currentRunLoop.runUntilDate(\$.NSDate.dateWithTimeIntervalSinceNow(12)); 'done'" > $D/out3 2>&1 ) &
for i in 1 2 3 4 5 6 7; do sleep 2; echo "NS +$((i*2))s: $(ask)"; done
echo "NS returned: $(cat $D/out3)"; echo "NS dialogs: $(dialogs 2>&1 | tr '\n' ' ')"
