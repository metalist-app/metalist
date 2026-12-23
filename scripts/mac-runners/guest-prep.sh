#!/bin/bash
# Sent to the guest over Tart's stdin channel by prepare.sh.
set -euo pipefail
[[ "$(sysctl -n hw.model)" == VirtualMac* ]]
[[ "$(uname -m)" == arm64 ]]
export PATH="$HOME/metalist-powershell:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:$PATH"
export HOMEBREW_NO_AUTO_UPDATE=1
export HOMEBREW_NO_ANALYTICS=1
export HOMEBREW_NO_ENV_HINTS=1
sudo -n mkdir -p /Users/runner/hostedtoolcache
sudo -n chown "$(id -u):$(id -g)" /Users/runner/hostedtoolcache
command -v git
command -v brew
xcode-select -p
mkdir "$HOME/metalist-powershell"
cd "$HOME/metalist-powershell"
curl --fail --location --silent --show-error --retry 3 -o powershell.tar.gz https://github.com/PowerShell/PowerShell/releases/download/v7.7.1/powershell-7.7.1-osx-arm64.tar.gz
printf '%s\n' '3f52dfa9246041c054f5014f43662e0823c25ad4a0e61401c878ad15b7863e27  powershell.tar.gz' | shasum -a 256 -c -
tar xzf powershell.tar.gz
unlink powershell.tar.gz
chmod +x ./pwsh
pwsh -NoProfile -NonInteractive -Command "Get-Host | Select-Object Version"
# The base may ship its own ~/actions-runner. Never install over or reuse it.
mkdir "$HOME/metalist-actions-runner"
cd "$HOME/metalist-actions-runner"
curl --fail --location --silent --show-error --retry 3 -o runner.tar.gz https://github.com/actions/runner/releases/download/v2.339.1/actions-runner-osx-arm64-2.339.1.tar.gz
printf '%s\n' '7858ee3f0b31047857e4d2a5ab1858ac57dc585152033cc3c806434376826962  runner.tar.gz' | shasum -a 256 -c -
tar xzf runner.tar.gz
unlink runner.tar.gz
./bin/Runner.Listener --version
if [[ ! -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]]; then
   brew install --cask google-chrome
fi
if [[ ! -x "/Applications/Firefox.app/Contents/MacOS/firefox" ]]; then
   brew install --cask firefox
fi
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --version
"/Applications/Firefox.app/Contents/MacOS/firefox" --version
sysctl hw.model hw.memsize hw.logicalcpu
df -h "$HOME"
