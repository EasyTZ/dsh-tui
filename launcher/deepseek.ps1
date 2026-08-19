#!/usr/bin/env pwsh
$basedir = Split-Path -Parent $MyInvocation.MyCommand.Definition

$exe = ""
if ($PSVersionTable.PSVersion -lt "6.0" -or $IsWindows) {
  # Fix case when both the Windows and Linux builds of Node are installed together
  $exe = ".exe"
}
if (Test-Path "$basedir/node$exe") {
  $node = "$basedir/node$exe"
} else {
  $node = "node$exe"
}

$ret = 0
if ($MyInvocation.ExpectingInput) {
  # Support pipeline input (e.g. '"prompt" | deepseek')
  $input | & $node "$basedir/deepseek.mjs" $args
} else {
  & $node "$basedir/deepseek.mjs" $args
}
$ret = $LASTEXITCODE
exit $ret
