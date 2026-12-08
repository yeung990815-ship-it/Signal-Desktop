# Copyright 2026 FirstGroup contributors
# SPDX-License-Identifier: AGPL-3.0-only

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$exe = Join-Path $PSScriptRoot 'FirstGroup-Signal.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
  [System.Windows.Forms.MessageBox]::Show(
    "Signal.exe was not found beside this launcher. Reinstall FirstGroup Signal or place this launcher beside Signal.exe.",
    'FirstGroup account launcher',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Error
  ) | Out-Null
  exit 1
}

$profilesRoot = Join-Path $env:APPDATA 'FirstGroup Signal Profiles'
New-Item -ItemType Directory -Path $profilesRoot -Force | Out-Null

$form = New-Object System.Windows.Forms.Form
$form.Text = 'FirstGroup Signal · Account Manager'
$form.StartPosition = 'CenterScreen'
$form.Size = New-Object System.Drawing.Size(560, 430)
$form.MinimumSize = New-Object System.Drawing.Size(560, 430)

$hint = New-Object System.Windows.Forms.Label
$hint.Text = 'Select one or more profiles. Each profile runs as an independent Signal instance with its own encrypted local data.'
$hint.Location = New-Object System.Drawing.Point(16, 14)
$hint.Size = New-Object System.Drawing.Size(510, 42)
$form.Controls.Add($hint)

$list = New-Object System.Windows.Forms.ListBox
$list.Location = New-Object System.Drawing.Point(16, 62)
$list.Size = New-Object System.Drawing.Size(510, 245)
$list.SelectionMode = [System.Windows.Forms.SelectionMode]::MultiExtended
$list.HorizontalScrollbar = $true
$form.Controls.Add($list)

$refresh = {
  $list.Items.Clear()
  [void]$list.Items.Add('Default Signal account')
  if (Test-Path -LiteralPath $profilesRoot) {
    Get-ChildItem -LiteralPath $profilesRoot -Directory |
      Sort-Object Name |
      ForEach-Object { [void]$list.Items.Add($_.Name) }
  }
}
& $refresh

$add = New-Object System.Windows.Forms.Button
$add.Text = 'Add account'
$add.Location = New-Object System.Drawing.Point(16, 322)
$add.Size = New-Object System.Drawing.Size(115, 34)
$add.Add_Click({
  $dialog = New-Object System.Windows.Forms.Form
  $dialog.Text = 'Add Signal account profile'
  $dialog.StartPosition = 'CenterParent'
  $dialog.Size = New-Object System.Drawing.Size(390, 155)
  $label = New-Object System.Windows.Forms.Label
  $label.Text = 'Profile name (letters, numbers, _ or -, up to 40 characters):'
  $label.Location = New-Object System.Drawing.Point(12, 12)
  $label.Size = New-Object System.Drawing.Size(350, 24)
  $dialog.Controls.Add($label)
  $input = New-Object System.Windows.Forms.TextBox
  $input.Location = New-Object System.Drawing.Point(12, 40)
  $input.Size = New-Object System.Drawing.Size(350, 24)
  $dialog.Controls.Add($input)
  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'Create'
  $ok.Location = New-Object System.Drawing.Point(202, 76)
  $ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $dialog.Controls.Add($ok)
  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Text = 'Cancel'
  $cancel.Location = New-Object System.Drawing.Point(287, 76)
  $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $dialog.Controls.Add($cancel)
  $dialog.AcceptButton = $ok
  $dialog.CancelButton = $cancel
  if ($dialog.ShowDialog($form) -eq [System.Windows.Forms.DialogResult]::OK) {
    $name = $input.Text.Trim().ToLowerInvariant()
    if ($name -notmatch '^[a-z0-9][a-z0-9_-]{0,39}$') {
      [System.Windows.Forms.MessageBox]::Show('Invalid profile name. Use 1-40 letters, numbers, underscores or hyphens; begin with a letter or number.') | Out-Null
    } else {
      $path = Join-Path $profilesRoot $name
      if (Test-Path -LiteralPath $path) {
        [System.Windows.Forms.MessageBox]::Show('That profile already exists.') | Out-Null
      } else {
        New-Item -ItemType Directory -Path $path | Out-Null
        & $refresh
        for ($i = 0; $i -lt $list.Items.Count; $i++) {
          if ([string]$list.Items[$i] -eq $name) { $list.SetSelected($i, $true); break }
        }
      }
    }
  }
  $dialog.Dispose()
})
$form.Controls.Add($add)

$start = New-Object System.Windows.Forms.Button
$start.Text = 'Launch selected'
$start.Location = New-Object System.Drawing.Point(144, 322)
$start.Size = New-Object System.Drawing.Size(130, 34)
$start.Add_Click({
  if ($list.SelectedItems.Count -eq 0) {
    [System.Windows.Forms.MessageBox]::Show('Select at least one account profile first.') | Out-Null
    return
  }
  foreach ($selected in @($list.SelectedItems)) {
    $profile = [string]$selected
    if ($profile -eq 'Default Signal account') {
      Start-Process -FilePath $exe -WorkingDirectory $PSScriptRoot
      continue
    }
    if ($profile -notmatch '^[a-z0-9][a-z0-9_-]{0,39}
})
$form.Controls.Add($start)

$openFolder = New-Object System.Windows.Forms.Button
$openFolder.Text = 'Open data folder'
$openFolder.Location = New-Object System.Drawing.Point(287, 322)
$openFolder.Size = New-Object System.Drawing.Size(125, 34)
$openFolder.Add_Click({ Start-Process explorer.exe -ArgumentList @($profilesRoot) })
$form.Controls.Add($openFolder)

$note = New-Object System.Windows.Forms.Label
$note.Text = 'Do not delete a profile folder to sign out. It contains that account’s encrypted Signal database and keys.'
$note.Location = New-Object System.Drawing.Point(16, 365)
$note.Size = New-Object System.Drawing.Size(510, 28)
$note.ForeColor = [System.Drawing.Color]::DarkRed
$form.Controls.Add($note)

[void]$form.ShowDialog()
$form.Dispose()
) { continue }
    Start-Process -FilePath $exe -ArgumentList @("--firstgroup-profile=$profile") -WorkingDirectory $PSScriptRoot
  }
})
$form.Controls.Add($start)

$openFolder = New-Object System.Windows.Forms.Button
$openFolder.Text = 'Open data folder'
$openFolder.Location = New-Object System.Drawing.Point(287, 322)
$openFolder.Size = New-Object System.Drawing.Size(125, 34)
$openFolder.Add_Click({ Start-Process explorer.exe -ArgumentList @($profilesRoot) })
$form.Controls.Add($openFolder)

$note = New-Object System.Windows.Forms.Label
$note.Text = 'Do not delete a profile folder to sign out. It contains that account’s encrypted Signal database and keys.'
$note.Location = New-Object System.Drawing.Point(16, 365)
$note.Size = New-Object System.Drawing.Size(510, 28)
$note.ForeColor = [System.Drawing.Color]::DarkRed
$form.Controls.Add($note)

[void]$form.ShowDialog()
$form.Dispose()
