@echo off
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.ytoffline.host" /f >nul 2>&1
reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.ytoffline.host" /f >nul 2>&1
rmdir /s /q "%LOCALAPPDATA%\yt-offline" >nul 2>&1
echo Removed. (Your downloaded files in Downloads\YT-Offline were kept.)
pause
