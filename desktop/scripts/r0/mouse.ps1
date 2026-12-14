# 클릭 통과 확인용. 클릭은 하지 않는다.
#   get            : 커서 위치 "x y"
#   move x y       : 커서를 옮기고 1px 흔들어 이동 메시지를 낸다
#   at x y         : 그 화면 좌표를 클릭하면 받게 될 최상위 창 핸들
param([string]$Action, [int]$X = 0, [int]$Y = 0)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
}
"@
[void][Win]::SetProcessDPIAware()
$p = New-Object Win+POINT
switch ($Action) {
  'get' { [void][Win]::GetCursorPos([ref]$p); "$($p.X) $($p.Y)" }
  'move' {
    [void][Win]::SetCursorPos($X, $Y)
    [Win]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero)
    [Win]::mouse_event(1, -1, 0, 0, [UIntPtr]::Zero)
  }
  'at' { $p.X = $X; $p.Y = $Y; [Win]::GetAncestor([Win]::WindowFromPoint($p), 2).ToInt64() }
}
