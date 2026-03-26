@echo off
:: wa.cmd — Windows CMD shim for WhatsApp CLI
:: Place this file anywhere on your PATH, or run it directly
:: Usage: wa.cmd [command] [options]

node "%~dp0wa.js" %*
