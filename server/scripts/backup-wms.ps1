# Backup do banco "wms" no PC servidor.
# Roda pelo Agendador de Tarefas do Windows (tarefa "WMS-Doteo backup", como SISTEMA), duas vezes por dia.
# Instalado em E:\WMS\scripts\backup-wms.ps1 (fora da pasta do git, para o "git pull" nunca mexer nele).
#
# O que faz, em ordem:
#   1. pg_dump no formato compacto (-Fc) para um arquivo ".parcial";
#   2. confere que o arquivo abre no pg_restore (se não abrir, é descartado);
#   3. tira o ".parcial" do nome: só arquivo completo e conferido vira "wms-AAAA-MM-DD_HHmm.dump";
#   4. apaga os backups com mais de 30 dias, mas sempre guarda os 10 mais novos;
#   5. escreve uma linha em E:\WMS\logs\backup.log ("OK ..." ou "ERRO ...").
# A senha do postgres é lida de E:\WMS\pgsenha.txt (só administradores e SISTEMA leem) e não aparece em lugar nenhum.

param(
  [string]$Pasta = "E:\WMS\backups",
  [string]$Log = "E:\WMS\logs\backup.log",
  [int]$Dias = 30,
  [int]$GuardarSempre = 10
)

$ErrorActionPreference = "Stop"
$bin = "C:\Program Files\PostgreSQL\18\bin"
$temp = $null

function Registrar($texto) {
  "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $texto" | Add-Content -Encoding UTF8 $Log
}

try {
  $env:PGPASSWORD = (Get-Content "E:\WMS\pgsenha.txt" -Raw).Trim()
  $env:PGHOST = "localhost"
  $env:PGUSER = "postgres"

  $arquivo = Join-Path $Pasta ("wms-" + (Get-Date -Format "yyyy-MM-dd_HHmm") + ".dump")
  $temp = "$arquivo.parcial"

  & "$bin\pg_dump.exe" -Fc -d wms -f $temp
  if ($LASTEXITCODE -ne 0) { throw "pg_dump saiu com código $LASTEXITCODE" }

  & "$bin\pg_restore.exe" --list $temp | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "o arquivo gerado não abre no pg_restore" }

  Move-Item $temp $arquivo
  $temp = $null
  $kb = [math]::Round((Get-Item $arquivo).Length / 1KB)

  # Só os arquivos deste script (wms-20...), nunca outros que estejam na pasta.
  $antigos = Get-ChildItem $Pasta -Filter "wms-20*.dump" |
    Sort-Object LastWriteTime -Descending |
    Select-Object -Skip $GuardarSempre |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$Dias) }
  $antigos | Remove-Item

  Registrar "OK $(Split-Path $arquivo -Leaf) ($kb KB); antigos apagados: $(@($antigos).Count)"
} catch {
  Registrar "ERRO $($_.Exception.Message)"
  if ($temp -and (Test-Path $temp)) { Remove-Item $temp }
  exit 1
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
