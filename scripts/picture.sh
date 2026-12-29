#!/bin/sh
# On a test machine: takes a picture of the screen and prints it in the log as lines that start with IMG: (base64, JPEG)
case "$(uname)" in
  Darwin) screencapture -x -t jpg screen.jpg ;;
  Linux) import -window root -quality 80 screen.jpg ;;
  *) powershell -Command 'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $s = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $b = New-Object System.Drawing.Bitmap $s.Width, $s.Height; [System.Drawing.Graphics]::FromImage($b).CopyFromScreen(0, 0, 0, 0, $b.Size); $b.Save("$pwd\screen.jpg", [System.Drawing.Imaging.ImageFormat]::Jpeg)' ;;
esac
echo "::group::picture"; base64 < screen.jpg | tr -d '\r\n' | fold -w 4000 | sed 's/^/IMG:/'; echo; echo "::endgroup::"
