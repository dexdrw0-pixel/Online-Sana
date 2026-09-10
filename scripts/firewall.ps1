# scripts/firewall.ps1
# Creates inbound Windows Firewall rules so the clinic server accepts LAN
# traffic on Public networks (phone hotspots, guest Wi-Fi) as well as Private
# ones. It self-elevates through UAC when not already running as admin, and is
# idempotent: rules that already exist are left untouched.
#
# Rules:
#   SanaClinicServerAPI   TCP  in  <Port>            (clinic API server)
#   SanaClinicDiscovery   UDP  in  <DiscoveryPort>   (UDP beacons / probes)
param(
  [int]$Port = 4100,
  [int]$DiscoveryPort = 41234
)

$ErrorActionPreference = 'Stop'

$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port -DiscoveryPort $DiscoveryPort"
  exit 0
}

$rules = @(
  @{ Name = 'SanaClinicServerAPI'; DisplayName = 'Sana Clinic Server API'; Protocol = 'TCP'; Port = $Port },
  @{ Name = 'SanaClinicDiscovery'; DisplayName = 'Sana Clinic Discovery'; Protocol = 'UDP'; Port = $DiscoveryPort }
)

foreach ($r in $rules) {
  if (Get-NetFirewallRule -Name $r.Name -ErrorAction SilentlyContinue) { continue }
  New-NetFirewallRule -DisplayName $r.DisplayName -Direction Inbound -Action Allow -Protocol $r.Protocol -LocalPort $r.Port -Profile Any -Name $r.Name | Out-Null
  Write-Host ("created rule {0}" -f $r.Name)
}