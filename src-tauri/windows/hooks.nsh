!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="SakuToko WiFi LAN"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="SakuToko WiFi LAN" dir=in action=allow protocol=TCP localport=8787 profile=private'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode != 1
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="SakuToko WiFi LAN"'
    ${If} $DeleteAppDataCheckboxState == 1
      RMDir /r "$APPDATA\SakuToko"
      RMDir /r "$LOCALAPPDATA\SakuToko-Recovery"
    ${EndIf}
  ${EndIf}
!macroend
