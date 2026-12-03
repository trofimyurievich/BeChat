@echo off
setlocal
chcp 65001 >nul
set "adb=%~dp0platform-tools\adb.exe"
set "apk=%~dp0BeChat-SMS.apk"
if not exist "%adb%" (
    echo Распакуйте официальные Android Platform-Tools. Папка platform-tools должна быть рядом с этим файлом.
    echo https://developer.android.com/tools/releases/platform-tools
    goto failure
)
if not exist "%apk%" (
    echo Положите BeChat-SMS.apk рядом с этим файлом.
    goto failure
)
echo Подключите разблокированный телефон по USB. Подтвердите отладку по USB на телефоне, если появится запрос.
"%adb%" -d install -r "%apk%"
if errorlevel 1 (
    echo Установка не завершена. Проверьте кабель, разрешение на отладку и сообщение выше.
    echo Если телефон только что запросил разрешение, подтвердите его и снова запустите этот файл.
    goto failure
)
echo BeChat SMS установлен. Откройте его на телефоне и нажмите «Разрешить доступ».
pause
exit /b 0

:failure
pause
exit /b 1
