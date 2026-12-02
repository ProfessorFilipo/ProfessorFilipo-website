# Sobe o backend local no Windows com as bibliotecas do WeasyPrint (Pango via MSYS2).
# Uso, a partir da raiz do repositorio:  .\scripts\dev-backend.ps1
# Detalhes: docs/02-getting-started.md (secao "Windows: WeasyPrint system libraries").

$repo = Split-Path -Parent $PSScriptRoot

# Pasta ucrt64\bin do MSYS2: variavel MSYS2_UCRT_BIN, ou as instalacoes padrao em C: ou D:
$msys = @($env:MSYS2_UCRT_BIN, "C:\msys64\ucrt64\bin", "D:\msys64\ucrt64\bin") |
        Where-Object { $_ -and (Test-Path "$_\libpango-1.0-0.dll") } |
        Select-Object -First 1
if (-not $msys) {
    Write-Host "Pango do MSYS2 nao encontrado (pasta ucrt64\bin). Veja docs/02-getting-started.md." -ForegroundColor Red
    exit 1
}

# Ambiente virtual do projeto: na raiz ou em backend\
$venv = @("$repo\.venv\Scripts", "$repo\backend\.venv\Scripts") |
        Where-Object { Test-Path "$_\python.exe" } |
        Select-Object -First 1
if (-not $venv) {
    Write-Host "Ambiente virtual (.venv) nao encontrado na raiz nem em backend\." -ForegroundColor Red
    exit 1
}

# Ordem do PATH, so nesta janela: o .venv primeiro (o 'python' continua sendo o do projeto)
# e o MSYS2 logo depois, antes de programas que trazem DLLs proprias do GTK, como o gnuplot.
$env:WEASYPRINT_DLL_DIRECTORIES = $msys
$env:PATH = "$venv;$msys;" + $env:PATH
Write-Host "MSYS2:  $msys" -ForegroundColor DarkGray
Write-Host "Python: $venv\python.exe" -ForegroundColor DarkGray

# O backend le o .env da pasta atual, por isso roda dentro de backend\
Push-Location "$repo\backend"
try {
    & "$venv\python.exe" -m uvicorn app.main:app --reload --port 8080
}
finally {
    Pop-Location
}

