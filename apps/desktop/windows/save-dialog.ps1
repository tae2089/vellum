# Answers the save dialog of one process through UI Automation, so the result does
# not depend on which window has the keyboard. Without -SaveAs it cancels.
param([Parameter(Mandatory)][int]$AppId, [string]$SaveAs)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ui = [System.Windows.Automation.AutomationElement]
$types = [System.Windows.Automation.ControlType]
$scope = [System.Windows.Automation.TreeScope]

function Where-Property($property, $value) {
  New-Object System.Windows.Automation.PropertyCondition($property, $value)
}

function Wait-For($what, $check) {
  $end = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $end) {
    $value = & $check
    if ($value) { return $value }
    Start-Sleep -Milliseconds 200
  }
  throw "Timed out: $what"
}

# #32770 is the window class of every Windows dialog. An owned dialog is listed below its owner.
function Find-Dialog {
  $isDialog = Where-Property $ui::ClassNameProperty '#32770'
  foreach ($window in $ui::RootElement.FindAll($scope::Children, (Where-Property $ui::ProcessIdProperty $AppId))) {
    $dialog = $window.FindFirst($scope::Element -bor $scope::Children, $isDialog)
    if ($dialog) { return $dialog }
  }
}

# Shell list items reuse small ids, so the control type has to match as well.
function Find-Control($dialog, $id, $type) {
  $dialog.FindFirst($scope::Descendants, (New-Object System.Windows.Automation.AndCondition(
        (Where-Property $ui::AutomationIdProperty $id), (Where-Property $ui::ControlTypeProperty $type))))
}

$dialog = Wait-For 'the save dialog to open' { Find-Dialog }
$button = '2' # IDCANCEL
if ($SaveAs) {
  $button = '1' # IDOK
  $name = Wait-For 'the file name field' { Find-Control $dialog '1001' $types::Edit }
  $name.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($SaveAs)
}
$control = Wait-For 'the dialog button' { Find-Control $dialog $button $types::Button }
$control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
$null = Wait-For 'the save dialog to close' { -not (Find-Dialog) }
