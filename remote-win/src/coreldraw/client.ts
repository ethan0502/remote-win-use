/**
 * CorelDrawClient runs on the Windows target, next to CorelDRAW. It talks to
 * CorelDRAW through local PowerShell COM automation and returns JSON-safe
 * results for the CorelDRAW MCP server.
 */
import { spawn } from 'node:child_process'

export interface CorelDrawClientOptions {
  powershellPath?: string
  timeoutMs?: number
}

export interface PowerShellResult {
  success: boolean
  stdout: string
  stderr: string
  exitCode: number | null
}

export interface CorelDrawResult {
  success: boolean
  data?: unknown
  error?: string
  raw?: PowerShellResult
}

export class CorelDrawClient {
  private powershellPath: string
  private timeoutMs: number

  constructor(opts: CorelDrawClientOptions = {}) {
    this.powershellPath = opts.powershellPath ?? process.env.CORELDRAW_POWERSHELL ?? 'powershell.exe'
    this.timeoutMs = opts.timeoutMs ?? Number(process.env.CORELDRAW_TIMEOUT_MS ?? 60_000)
  }

  async ping(): Promise<CorelDrawResult> {
    return this.runJson(`
$app = New-Object -ComObject CorelDRAW.Application
[pscustomobject]@{
  reachable = $true
  version = $app.Version
  visible = $app.Visible
}
`)
  }

  async getVersion(): Promise<CorelDrawResult> {
    return this.runJson(`
$app = New-Object -ComObject CorelDRAW.Application
[pscustomobject]@{
  version = $app.Version
  path = $app.Path
  visible = $app.Visible
}
`)
  }

  async openDocument(path: string, visible = true): Promise<CorelDrawResult> {
    return this.runJson(`
$path = ${psString(path)}
$app = New-Object -ComObject CorelDRAW.Application
$app.Visible = ${visible ? '$true' : '$false'}
$doc = $app.OpenDocument($path)
[pscustomobject]@{
  name = $doc.Name
  fullName = $doc.FullFileName
  pages = $doc.Pages.Count
  dirty = $doc.Dirty
}
`)
  }

  async getDocumentState(): Promise<CorelDrawResult> {
    return this.runJson(`
$app = New-Object -ComObject CorelDRAW.Application
$doc = $app.ActiveDocument
if ($null -eq $doc) { throw 'No active CorelDRAW document.' }
$page = $doc.ActivePage
$selectionCount = 0
try { $selectionCount = $doc.SelectionRange.Count } catch { $selectionCount = 0 }
[pscustomobject]@{
  name = $doc.Name
  fullName = $doc.FullFileName
  pages = $doc.Pages.Count
  activePage = $(if ($null -ne $page) { $page.Name } else { $null })
  width = $(if ($null -ne $page) { $page.SizeWidth } else { $null })
  height = $(if ($null -ne $page) { $page.SizeHeight } else { $null })
  selectionCount = $selectionCount
  dirty = $doc.Dirty
}
`)
  }

  // Shape-property enumeration is the ground-truth verification channel: it
  // distinguishes overlapping same-colored shapes that renders/screenshots
  // cannot (e.g. a stray ellipse hiding under the intended circle).
  async listShapes(maxShapes = 200): Promise<CorelDrawResult> {
    return this.runJson(`
$maxShapes = ${Math.max(1, Math.floor(maxShapes))}
$app = New-Object -ComObject CorelDRAW.Application
$doc = $app.ActiveDocument
if ($null -eq $doc) { throw 'No active CorelDRAW document.' }
$page = $doc.ActivePage
$shapes = @()
foreach ($layer in $page.Layers) {
  $ls = $layer.Shapes
  for ($i = 1; $i -le $ls.Count; $i++) {
    if ($shapes.Count -ge $maxShapes) { break }
    $s = $ls.Item($i)
    $fill = $null
    try {
      if ($s.Fill.Type -eq 1) { $c = $s.Fill.UniformColor; $fill = "$($c.RGBRed),$($c.RGBGreen),$($c.RGBBlue)" }
    } catch { }
    $shapes += [pscustomobject]@{
      layer = $layer.Name
      index = $i
      type = $s.Type
      name = $s.Name
      centerX = $s.CenterX
      centerY = $s.CenterY
      width = $s.SizeWidth
      height = $s.SizeHeight
      fillRGB = $fill
    }
  }
  if ($shapes.Count -ge $maxShapes) { break }
}
[pscustomobject]@{
  page = $page.Name
  count = $shapes.Count
  truncated = ($shapes.Count -ge $maxShapes)
  shapes = $shapes
}
`)
  }

  async exportPdf(outputPath: string, sourcePath?: string): Promise<CorelDrawResult> {
    return this.runJson(`
$outputPath = ${psString(outputPath)}
$sourcePath = ${sourcePath ? psString(sourcePath) : '$null'}
$app = New-Object -ComObject CorelDRAW.Application
if ($null -ne $sourcePath -and $sourcePath -ne '') {
  $doc = $app.OpenDocument($sourcePath)
} else {
  $doc = $app.ActiveDocument
}
if ($null -eq $doc) { throw 'No active CorelDRAW document.' }
$doc.PublishToPDF($outputPath)
[pscustomobject]@{
  outputPath = $outputPath
  exists = [System.IO.File]::Exists($outputPath)
  source = $doc.FullFileName
}
`)
  }

  // ExportBitmap cannot be called late-bound from PowerShell: CorelDRAW's IDispatch
  // rejects the VARIANT args (DISP_E_TYPEMISMATCH) and PowerShell misdispatches the
  // member as a property-set. Early-bind instead: convert VGCoreAuto.tlb to an interop
  // assembly at runtime and invoke IVGDocument.ExportBitmap through it.
  async exportPng(outputPath: string, sourcePath?: string, width?: number, height?: number): Promise<CorelDrawResult> {
    return this.runJson(`
$outputPath = ${psString(outputPath)}
$sourcePath = ${sourcePath ? psString(sourcePath) : '$null'}
$width = ${Number.isFinite(width) ? String(width) : '$null'}
$height = ${Number.isFinite(height) ? String(height) : '$null'}
Add-Type -TypeDefinition @'
using System;
using System.Reflection;
using System.Runtime.InteropServices;
public class VGCoreTlbHelper : ITypeLibImporterNotifySink {
  [DllImport("oleaut32.dll", PreserveSig = false)]
  public static extern System.Runtime.InteropServices.ComTypes.ITypeLib LoadTypeLib([MarshalAs(UnmanagedType.LPWStr)] string szFile);
  public void ReportEvent(ImporterEventKind eventKind, int eventCode, string eventMsg) { }
  public Assembly ResolveRef(object typeLib) {
    TypeLibConverter c = new TypeLibConverter();
    return c.ConvertTypeLibToAssembly(typeLib, "ref.dll", 0, this, null, null, "ref", null);
  }
}
'@
$app = New-Object -ComObject CorelDRAW.Application
if ($null -ne $sourcePath -and $sourcePath -ne '') {
  $doc = $app.OpenDocument($sourcePath)
} else {
  $doc = $app.ActiveDocument
}
if ($null -eq $doc) { throw 'No active CorelDRAW document.' }
# Interop generation costs seconds; cache the assembly on disk, keyed by the
# CorelDRAW major version so an upgrade regenerates it.
# $app.Version is "Version 27.0.0.121" — take the first number, not a dot-split.
$verMajor = [regex]::Match($app.Version, '\\d+').Value
$interopDir = Join-Path $env:LOCALAPPDATA 'remote-win\\interop'
$interopFile = "VGCoreAuto.Interop.v$verMajor.dll"
$interopDll = Join-Path $interopDir $interopFile
$asm = $null
if (Test-Path $interopDll) {
  try { $asm = [System.Reflection.Assembly]::LoadFrom($interopDll) } catch { $asm = $null }
}
if ($null -eq $asm -or $null -eq $asm.GetType('VGCoreAuto.Interop.IVGDocument')) {
  $appDir = $app.Path.TrimEnd('\\')
  $tlbPath = @(
    (Join-Path $appDir 'TypeLibs\\VGCoreAuto.tlb'),
    (Join-Path (Split-Path $appDir) 'Programs64\\TypeLibs\\VGCoreAuto.tlb')
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $tlbPath) {
    $tlbPath = Get-ChildItem 'Registry::HKEY_CLASSES_ROOT\\TypeLib' -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ChildItem $_.PSPath -ErrorAction SilentlyContinue } |
      ForEach-Object { (Get-ItemProperty "$($_.PSPath)\\0\\win64" -ErrorAction SilentlyContinue).'(default)' } |
      Where-Object { $_ -like '*VGCoreAuto.tlb' } | Select-Object -First 1
  }
  if (-not $tlbPath) { throw 'VGCoreAuto.tlb type library not found; cannot early-bind ExportBitmap.' }
  $tlb = [VGCoreTlbHelper]::LoadTypeLib($tlbPath)
  $conv = New-Object System.Runtime.InteropServices.TypeLibConverter
  New-Item -ItemType Directory -Force -Path $interopDir | Out-Null
  # AssemblyBuilder.Save writes to the Win32 process CWD at conversion time.
  # Push-Location only moves PowerShell's location, NOT the process CWD — must
  # use Directory.SetCurrentDirectory or the DLL lands in the wrong directory.
  $origCwd = [System.IO.Directory]::GetCurrentDirectory()
  try {
    [System.IO.Directory]::SetCurrentDirectory($interopDir)
    $asm = $conv.ConvertTypeLibToAssembly($tlb, $interopFile, 0, (New-Object VGCoreTlbHelper), $null, $null, 'VGCoreAuto.Interop', $null)
    try { $asm.Save($interopFile) } catch { }
  } finally { [System.IO.Directory]::SetCurrentDirectory($origCwd) }
}
$exportMethod = $asm.GetType('VGCoreAuto.Interop.IVGDocument').GetMethod('ExportBitmap')
$missing = [Type]::Missing
$w = $(if ($null -ne $width) { [int]$width } else { 0 })
$h = $(if ($null -ne $height) { [int]$height } else { 0 })
# Positional args per IVGDocument.ExportBitmap: FileName, Filter(cdrPNG=802),
# Range(cdrCurrentPage=1), ImageType(cdrRGBColorImage=4), Width, Height (0 = natural size),
# ResolutionX, ResolutionY, AntiAliasing(cdrNormalAntiAliasing=1), Dithered, Transparent,
# UseColorProfile, MaintainLayers, Compression(cdrCompressionNone=0), PaletteOptions, ExportArea
$exportFilter = $exportMethod.Invoke($doc, @($outputPath, 802, 1, 4, $w, $h, 96, 96, 1, $false, $false, $true, $false, 0, $missing, $missing))
$finishMethod = $exportFilter.GetType().GetMethod('Finish')
if ($null -ne $finishMethod) { $null = $finishMethod.Invoke($exportFilter, @()) }
else { $null = [System.__ComObject].InvokeMember('Finish', [System.Reflection.BindingFlags]::InvokeMethod, $null, $exportFilter, @()) }
[pscustomobject]@{
  outputPath = $outputPath
  exists = [System.IO.File]::Exists($outputPath)
  source = $doc.FullFileName
}
`)
  }

  async runPowerShell(script: string): Promise<PowerShellResult> {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    return new Promise((resolve) => {
      const child = spawn(this.powershellPath, [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encoded,
      ], { windowsHide: true })

      let stdout = ''
      let stderr = ''
      let done = false
      const timer = setTimeout(() => {
        if (done) return
        done = true
        child.kill()
        resolve({ success: false, stdout, stderr: `${stderr}\nTimed out after ${this.timeoutMs}ms`.trim(), exitCode: null })
      }, this.timeoutMs)

      child.stdout.on('data', (chunk) => { stdout += String(chunk) })
      child.stderr.on('data', (chunk) => { stderr += String(chunk) })
      child.on('close', (code) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ success: code === 0, stdout: stdout.trim(), stderr: stderr.trim(), exitCode: code })
      })
      child.on('error', (err) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ success: false, stdout, stderr: err.message, exitCode: null })
      })
    })
  }

  private async runJson(body: string): Promise<CorelDrawResult> {
    const script = `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
try {
$__result = & {
${body}
}
$__result | ConvertTo-Json -Compress -Depth 8
}
catch {
  [pscustomobject]@{
    success = $false
    error = $_.Exception.Message
  } | ConvertTo-Json -Compress -Depth 8
  exit 1
}
`
    const raw = await this.runPowerShell(script)
    if (!raw.stdout) {
      return { success: false, error: raw.stderr || 'CorelDRAW PowerShell command produced no JSON output.', raw }
    }

    try {
      const parsed = JSON.parse(raw.stdout)
      if (parsed && parsed.success === false) {
        return { success: false, error: parsed.error || raw.stderr || 'CorelDRAW command failed.', raw }
      }
      return { success: raw.success, data: parsed, error: raw.success ? undefined : raw.stderr, raw }
    } catch (err: any) {
      return { success: false, error: `Failed to parse CorelDRAW PowerShell JSON: ${err?.message || err}`, raw }
    }
  }
}

function psString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}
