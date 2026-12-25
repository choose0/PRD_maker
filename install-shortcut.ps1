# 바탕화면에 'PRD 회의실' 바로가기를 만든다
$desktop = [Environment]::GetFolderPath('Desktop')
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $desktop 'PRD 회의실.lnk'))
$link.TargetPath = 'powershell.exe'
$link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSScriptRoot\start.ps1`""
$link.WorkingDirectory = $PSScriptRoot
$link.WindowStyle = 7
$link.IconLocation = "$PSScriptRoot\public\app-icon.ico"
$link.Save()
Write-Output "만들었습니다: $desktop\PRD 회의실.lnk"
