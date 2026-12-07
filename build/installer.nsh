!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "StrFunc.nsh"

ManifestDPIAware true

!define NORA_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

!ifndef BUILD_UNINSTALLER
  Var /GLOBAL NoraOptionsDialog
  Var /GLOBAL NoraDesktopCheckbox
  Var /GLOBAL NoraAutoStartCheckbox
  Var /GLOBAL NoraDesktopChecked
  Var /GLOBAL NoraAutoStartChecked
  Var /GLOBAL NoraOptionsMode
  Var /GLOBAL NoraPreviousInstallDir
  Var /GLOBAL NoraConfirmedDir

  ; 确保用户自定义目录后自动附加 \NoraMusic（静默安装 /D= 保持原路径不变）
  Function NoraEnsureAppSubdir
    IfSilent nora_dir_done
    ; 去掉末尾多余的反斜杠
    StrLen $1 $INSTDIR
    ${If} $1 > 3
      StrCpy $2 $INSTDIR 1 -1
      ${If} $2 == "\"
        IntOp $1 $1 - 1
        StrCpy $INSTDIR $INSTDIR $1
      ${EndIf}
    ${EndIf}

    ; 检查末尾是否已是 \${APP_FILENAME}（不区分大小写）
    StrCpy $3 "\${APP_FILENAME}"
    StrLen $4 $3
    StrLen $1 $INSTDIR
    ${If} $1 >= $4
      StrCpy $5 $INSTDIR "" -$4
      ${If} $5 != $3
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
    ${Else}
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${EndIf}
    nora_dir_done:
  FunctionEnd

  ; 在构建器声明安装范围与注册表键后编译这些函数。
  !macro customHeader
  Function NoraLoadInstallOptions
    StrCpy $NoraOptionsMode $installMode
    StrCpy $NoraDesktopChecked "${BST_CHECKED}"
    StrCpy $NoraAutoStartChecked "${BST_CHECKED}"

    ; 在旧卸载器运行前按当前安装范围读取用户实际保留的入口。
    ReadRegStr $NoraPreviousInstallDir SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ${If} $NoraPreviousInstallDir != ""
      StrCpy $NoraDesktopChecked "${BST_UNCHECKED}"
      ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "ShortcutName"
      ${If} $R0 == ""
        StrCpy $R0 "${SHORTCUT_NAME}"
      ${EndIf}
      ${If} ${FileExists} "$DESKTOP\$R0.lnk"
        StrCpy $NoraDesktopChecked "${BST_CHECKED}"
      ${EndIf}

      StrCpy $NoraAutoStartChecked "${BST_UNCHECKED}"
      ReadRegStr $R0 HKCU "${NORA_RUN_KEY}" "${PRODUCT_NAME}"
      ${If} $R0 != ""
        StrCpy $NoraAutoStartChecked "${BST_CHECKED}"
      ${EndIf}
    ${EndIf}
  FunctionEnd

  Function NoraOptionsPageCreate
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    ${If} $NoraOptionsMode != $installMode
      Call NoraLoadInstallOptions
    ${EndIf}
    Call NoraEnsureAppSubdir

    !insertmacro MUI_HEADER_TEXT "安装选项" "确认安装路径与快捷方式、开机自启设置"
    nsDialogs::Create 1018
    Pop $NoraOptionsDialog
    ${If} $NoraOptionsDialog == error
      Quit
    ${EndIf}

    ${NSD_CreateLabel} 0 4u 100% 24u "最终安装目录：$INSTDIR"
    Pop $0

    ${NSD_CreateCheckbox} 0 36u 100% 14u "创建桌面快捷方式（${SHORTCUT_NAME}）"
    Pop $NoraDesktopCheckbox
    ${NSD_SetState} $NoraDesktopCheckbox $NoraDesktopChecked
    ${NSD_OnClick} $NoraDesktopCheckbox NoraOptionsChanged

    ${NSD_CreateCheckbox} 0 56u 100% 14u "开机自动启动 ${PRODUCT_NAME}"
    Pop $NoraAutoStartCheckbox
    ${NSD_SetState} $NoraAutoStartCheckbox $NoraAutoStartChecked
    ${NSD_OnClick} $NoraAutoStartCheckbox NoraOptionsChanged

    ${NSD_CreateLabel} 0 84u 100% 28u "提示：安装完成后将在开始菜单及「应用和功能」中提供完整的卸载入口，并保留您的本地音乐文件。"
    Pop $0

    nsDialogs::Show
  FunctionEnd

  Function NoraOptionsChanged
    Pop $0 ; nsDialogs 传入触发事件的控件句柄
    ${NSD_GetState} $NoraDesktopCheckbox $NoraDesktopChecked
    ${NSD_GetState} $NoraAutoStartCheckbox $NoraAutoStartChecked
  FunctionEnd

  Function NoraOptionsPageLeave
    ; 拒绝覆盖时停留在选项页，用户可返回选择其他目录。
    ${If} $NoraConfirmedDir != $INSTDIR
    ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      MessageBox MB_YESNO|MB_ICONQUESTION "目标目录已存在 ${PRODUCT_NAME}（$INSTDIR）。$\r$\n$\r$\n是否覆盖安装？" IDYES nora_mark_confirmed
      Abort
      nora_mark_confirmed:
      StrCpy $NoraConfirmedDir $INSTDIR
    ${EndIf}
  FunctionEnd
  !macroend

  !macro customInit
    ${If} ${Silent}
    ${OrIf} ${isUpdated}
      Call NoraLoadInstallOptions
    ${Else}
      ; 检测是否已安装（先查当前用户，再查所有用户）
      ReadRegStr $R0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${If} $R0 == ""
        ReadRegStr $R0 HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      ${EndIf}
      ${If} $R0 != ""
        MessageBox MB_YESNO|MB_ICONQUESTION "检测到当前电脑已安装 ${PRODUCT_NAME}（路径：$R0）。$\r$\n$\r$\n是否覆盖安装？$\r$\n选择「是」将保留您的资料库、歌单与插件并覆盖安装；$\r$\n选择「否」将退出安装程序。" IDYES nora_confirm_overwrite
        Quit
        nora_confirm_overwrite:
        StrCpy $NoraConfirmedDir $R0
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    Page custom NoraOptionsPageCreate NoraOptionsPageLeave
  !macroend

  !macro customInstall
    ${If} $NoraPreviousInstallDir == ""
      ; 首次非交互安装沿用构建器的快捷方式默认值，不添加自启。
      ${If} ${Silent}
      ${OrIf} ${isUpdated}
        Goto nora_options_done
      ${EndIf}
    ${EndIf}

    ${If} $NoraDesktopChecked != ${BST_CHECKED}
      Delete "$newDesktopLink"
    ${ElseIfNot} ${isNoDesktopShortcut}
      ; 旧版卸载器可能已删掉快捷方式。更换目录时也要更新目标。
      ${If} $NoraPreviousInstallDir != $INSTDIR
      ${OrIfNot} ${FileExists} "$newDesktopLink"
        CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${EndIf}
    ${EndIf}

    ${If} $NoraAutoStartChecked == ${BST_CHECKED}
      ReadRegStr $R0 HKCU "${NORA_RUN_KEY}" "${PRODUCT_NAME}"
      ${If} $R0 != '"$appExe"'
        WriteRegStr HKCU "${NORA_RUN_KEY}" "${PRODUCT_NAME}" '"$appExe"'
      ${EndIf}
    ${Else}
      DeleteRegValue HKCU "${NORA_RUN_KEY}" "${PRODUCT_NAME}"
    ${EndIf}
    nora_options_done:

    ; 在开始菜单中提供显式卸载快捷方式
    !ifdef MENU_FILENAME
      IfFileExists "$SMPROGRAMS\${MENU_FILENAME}\*.*" 0 +2
      CreateShortcut "$SMPROGRAMS\${MENU_FILENAME}\卸载 ${PRODUCT_NAME}.lnk" "$INSTDIR\${UNINSTALL_FILENAME}" "" "$INSTDIR\${UNINSTALL_FILENAME}" 0
    !endif
  !macroend
!endif

!ifdef BUILD_UNINSTALLER
  !macro customUnInstall
    ${IfNot} ${isUpdated}
      DeleteRegValue HKCU "${NORA_RUN_KEY}" "${PRODUCT_NAME}"
    ${EndIf}

    ; 桌面快捷方式由构建器按 --keep-shortcuts 处理。
    !ifdef MENU_FILENAME
      Delete "$SMPROGRAMS\${MENU_FILENAME}\卸载 ${PRODUCT_NAME}.lnk"
      RMDir "$SMPROGRAMS\${MENU_FILENAME}"
    !endif

    ; 交互卸载时询问是否同时清除本地资料库与插件数据（静默卸载保持 --delete-app-data 原生行为）
    IfSilent nora_uninst_done
    MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除本地资料库、歌单与插件数据？$\r$\n$\r$\n选择「否」将保留个人数据，后续重新安装时可自动恢复。" IDYES nora_delete_profile
    Goto nora_uninst_done
    nora_delete_profile:
    SetShellVarContext current
    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    nora_uninst_done:
  !macroend
!endif
