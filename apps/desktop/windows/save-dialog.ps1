# Answers the save dialog of one process with window messages, so it works while
# another window has the keyboard or covers the screen, as the first sign-in page
# does on GitHub's ARM64 machines. Without -SaveAs it cancels.
param([Parameter(Mandatory)][int]$AppId, [string]$SaveAs)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Win {
  delegate bool Visit(IntPtr window, IntPtr unused);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr unused);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr unused);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassNameW(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, StringBuilder l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr window, uint message, IntPtr w, IntPtr l);

  static string ClassOf(IntPtr window) {
    var name = new StringBuilder(256);
    GetClassNameW(window, name, name.Capacity);
    return name.ToString();
  }

  // #32770 is the window class of every Windows dialog.
  public static IntPtr Dialog(uint app) {
    var found = IntPtr.Zero;
    EnumWindows((window, unused) => {
      uint process;
      GetWindowThreadProcessId(window, out process);
      if (process == app && IsWindowVisible(window) && ClassOf(window) == "#32770") found = window;
      return found == IntPtr.Zero;
    }, IntPtr.Zero);
    return found;
  }

  public static IntPtr Control(IntPtr dialog, string type, int id) {
    var found = IntPtr.Zero;
    EnumChildWindows(dialog, (window, unused) => {
      if (GetDlgCtrlID(window) == id && ClassOf(window) == type && IsWindowVisible(window) && IsWindowEnabled(window)) found = window;
      return found == IntPtr.Zero;
    }, IntPtr.Zero);
    return found;
  }

  public static string[] Controls(IntPtr dialog) {
    var all = new List<string>();
    EnumChildWindows(dialog, (window, unused) => {
      all.Add(ClassOf(window) + " id=" + GetDlgCtrlID(window) + " visible=" + IsWindowVisible(window));
      return true;
    }, IntPtr.Zero);
    return all.ToArray();
  }

  public static string Text(IntPtr control) {
    var text = new StringBuilder(1024);
    SendMessageW(control, 0x000D /* WM_GETTEXT */, (IntPtr)text.Capacity, text);
    return text.ToString();
  }

  // Replaces the text one character at a time, as the keyboard does.
  public static void Type(IntPtr control, string text) {
    SendMessageW(control, 0x00B1 /* EM_SETSEL */, IntPtr.Zero, (IntPtr)(-1));
    foreach (var letter in text) SendMessageW(control, 0x0102 /* WM_CHAR */, (IntPtr)letter, (IntPtr)1);
  }

  // What a dialog receives when its button is pressed.
  public static void Press(IntPtr dialog, int id, IntPtr button) {
    if (!PostMessageW(dialog, 0x0111 /* WM_COMMAND */, (IntPtr)id, button))
      throw new System.ComponentModel.Win32Exception();
  }
}
'@

function Wait-For($what, [scriptblock]$check) {
  $end = (Get-Date).AddSeconds(30)
  while (-not (& $check)) {
    if ((Get-Date) -ge $end) {
      $open = [Win]::Dialog($AppId)
      $controls = if ($open -eq [IntPtr]::Zero) { 'none, no dialog is open' } else { [Win]::Controls($open) -join "`n" }
      throw "Timed out: $what`nControls in the dialog:`n$controls"
    }
    Start-Sleep -Milliseconds 200
  }
}

$none = [IntPtr]::Zero
$id = if ($SaveAs) { 1 } else { 2 } # IDOK, IDCANCEL
Wait-For 'the save dialog to open' { [Win]::Dialog($AppId) -ne $none }
$dialog = [Win]::Dialog($AppId)
Wait-For 'the file name field' { [Win]::Control($dialog, 'Edit', 1001) -ne $none }
Wait-For 'the dialog button' { [Win]::Control($dialog, 'Button', $id) -ne $none }
if ($SaveAs) {
  $name = [Win]::Control($dialog, 'Edit', 1001)
  # The dialog fills in the suggested name after it opens, which would replace a name typed earlier.
  Wait-For 'the suggested name' { [Win]::Text($name) }
  [Win]::Type($name, $SaveAs)
  $typed = [Win]::Text($name)
  if ($typed -ne $SaveAs) { throw "The file name field holds '$typed' instead of '$SaveAs'" }
}
[Win]::Press($dialog, $id, [Win]::Control($dialog, 'Button', $id))
Wait-For 'the save dialog to close' { [Win]::Dialog($AppId) -eq $none }
