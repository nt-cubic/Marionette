# Only address the isolated instance and exact fixture labels.
# No synthetic global mouse input and no permission is ever granted.
param(
    [Parameter(Mandatory=$true)][int]$AppProcessId,
    [Parameter(Mandatory=$true)][string]$ExpectedExecutable,
    [Parameter(Mandatory=$true)][long]$MainWindow,
    [switch]$OpenFixture
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$target = Get-Process -Id $AppProcessId -ErrorAction Stop
if ($target.Path -ne $ExpectedExecutable) { throw "Unexpected test application" }
$element = [System.Windows.Automation.AutomationElement]
$tree = [System.Windows.Automation.TreeScope]
$byOwner = [System.Windows.Automation.PropertyCondition]::new($element::ProcessIdProperty, $AppProcessId)
$popup = 0
$labels = @("S29 Reject A", "S29 Reject B", "S29 Answer A", "S29 Answer B")
if ($OpenFixture) { $labels = @("Select S54") }
foreach ($label in $labels) {
    $byLabel = [System.Windows.Automation.PropertyCondition]::new($element::NameProperty, $label)
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    $hit = $false
    while (!$hit -and [DateTime]::UtcNow -lt $deadline) {
        if ($target.HasExited) { throw "Test app exited" }
        foreach ($win in $element::RootElement.FindAll($tree::Children, $byOwner)) {
            try {
                $handle = $win.Current.NativeWindowHandle
                if (!$handle -or $handle -eq $MainWindow -or $win.Current.IsOffscreen) { continue }
                $item = $win.FindFirst($tree::Descendants, $byLabel)
                if (!$item -or !$item.Current.IsEnabled -or $item.Current.IsOffscreen) { continue }
                if ($OpenFixture) {
                    # Only the full-conversation action should be present on this multi-select fixture.
                    $buttons = $win.FindAll($tree::Descendants, [System.Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))
                    if ($buttons.Count -ne 1) { continue }
                    $item = $buttons[0]
                    # Windows PowerShell loads a BOM-less script with the legacy code page.
                    $zhMain = -join [char[]](0x6253,0x5f00,0x4e3b,0x7a97,0x53e3)
                    $zhConversation = -join [char[]](0x6253,0x5f00,0x5bf9,0x8bdd)
                    if ($item.Current.Name -notin @("Open Marionette", "Open conversation", $zhMain, $zhConversation)) { continue }
                }
                if ($item.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button) {continue}
                if ($popup -and $popup -ne $handle) { throw "Unexpected replacement popup" }
                $popup = $handle
                $pattern = $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
                $pattern.Invoke()
                Write-Output "$label invoked on popup $handle"
                $hit = $true
                break
            } catch [System.Windows.Automation.ElementNotAvailableException] {
                # A just-dismissed view is no longer a candidate.
            }
        }
        Start-Sleep -Milliseconds 120
    }
    if (!$hit) {
        foreach ($win in $element::RootElement.FindAll($tree::Children, $byOwner)) {
            $hwnd = $win.Current.NativeWindowHandle
            $rect = $win.Current.BoundingRectangle
            Write-Output "Fixture HWND $hwnd bounds $rect offscreen $($win.Current.IsOffscreen)"
            if ($hwnd -eq $MainWindow) {continue}
            if ($rect.Width -gt 200 -and $rect.Height -gt 100 -and !$target.HasExited) {
                $scratch = Join-Path $env:TEMP "marionette-e2e-durability"
                & (Join-Path $scratch "winops.ps1") -Handle $hwnd -Action shot -Expect (Join-Path $scratch "notice-failed.png")
            }
            foreach ($item in $win.FindAll($tree::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {
                if ($item.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
                    Write-Output "Button visible=$(!$item.Current.IsOffscreen) enabled=$($item.Current.IsEnabled) fixture=$($item.Current.Name -match '^S29')"
                }
            }
        }
        throw "No enabled test button for $label"
    }
}
