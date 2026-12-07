param(
  [Parameter(Mandatory)] [ValidateSet('Pause', 'Play', 'Next')] [string] $Action,
  [Parameter(Mandatory)] [string] $TrackTitle
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$propertiesType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 `
    -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Wait-Operation($Operation, [type] $ResultType) {
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  if (-not $task.Wait(2000)) { throw 'Windows media operation timed out' }
  return $task.Result
}

$manager = Wait-Operation ($managerType::RequestAsync()) $managerType
$deadline = [DateTime]::UtcNow.AddSeconds(5)
$selection = @()
do {
  $selection = @($manager.GetSessions() | Where-Object {
    $metadata = Wait-Operation ($_.TryGetMediaPropertiesAsync()) $propertiesType
    $metadata.Title -ceq $TrackTitle
  })
  if ($selection.Count -gt 0) { break }
  Start-Sleep -Milliseconds 80
} while ([DateTime]::UtcNow -lt $deadline)

# The test track has a per-run title. Only address a single matching session.
if ($selection.Count -ne 1) { throw "Expected one Windows media session for the test track, found $($selection.Count)" }
$session = $selection[0]
$operation = switch ($Action) {
  'Pause' { $session.TryPauseAsync() }
  'Play' { $session.TryPlayAsync() }
  'Next' { $session.TrySkipNextAsync() }
}
if (-not (Wait-Operation $operation ([bool]))) { throw "Windows rejected the $Action media action" }
