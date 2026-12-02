#requires -Version 5.1
param(
    [Parameter(Mandatory = $true)][string]$IpAddress
)
$ErrorActionPreference = 'Stop'

function ConvertTo-Pem {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][byte[]]$Bytes
    )
    $b64 = [System.Convert]::ToBase64String($Bytes)
    $sb = [System.Text.StringBuilder]::new()
    $null = $sb.Append("-----BEGIN $Label-----`n")
    for ($i = 0; $i -lt $b64.Length; $i += 64) {
        $len = [System.Math]::Min(64, $b64.Length - $i)
        $null = $sb.Append($b64.Substring($i, $len)).Append("`n")
    }
    $null = $sb.Append("-----END $Label-----`n")
    return $sb.ToString()
}

function Write-DerLength {
    param(
        [System.IO.MemoryStream]$Stream,
        [int]$Length
    )
    if ($Length -lt 0x80) {
        $Stream.WriteByte([byte]$Length)
        return
    }
    $lenBytes = [System.Collections.Generic.List[byte]]::new()
    $remaining = $Length
    while ($remaining -gt 0) {
        $lenBytes.Add([byte]($remaining -band 0xFF))
        $remaining = $remaining -shr 8
    }
    $Stream.WriteByte([byte](0x80 -bor $lenBytes.Count))
    for ($i = $lenBytes.Count - 1; $i -ge 0; $i--) {
        $Stream.WriteByte($lenBytes[$i])
    }
}

function Write-DerInteger {
    param(
        [System.IO.MemoryStream]$Stream,
        [byte[]]$Value
    )
    $offset = 0
    while ($offset -lt ($Value.Length - 1) -and $Value[$offset] -eq 0) {
        $offset++
    }
    $count = $Value.Length - $offset
    $needsPrefix = (($Value[$offset] -band 0x80) -ne 0)
    $Stream.WriteByte(0x02)
    Write-DerLength -Stream $Stream -Length ($count + $(if ($needsPrefix) { 1 } else { 0 }))
    if ($needsPrefix) {
        $Stream.WriteByte(0x00)
    }
    $Stream.Write($Value, $offset, $count)
}

function Export-RsaPrivateKeyPem {
    param([Parameter(Mandatory = $true)][System.Security.Cryptography.RSA]$Rsa)
    if ($null -ne $Rsa.PSObject.Methods['ExportRSAPrivateKeyPem']) {
        return $Rsa.ExportRSAPrivateKeyPem()
    }
    $p = $Rsa.ExportParameters($true)
    $body = [System.IO.MemoryStream]::new()
    $seq = [System.IO.MemoryStream]::new()
    try {
        Write-DerInteger -Stream $body -Value ([byte[]]@(0))
        Write-DerInteger -Stream $body -Value $p.Modulus
        Write-DerInteger -Stream $body -Value $p.Exponent
        Write-DerInteger -Stream $body -Value $p.D
        Write-DerInteger -Stream $body -Value $p.P
        Write-DerInteger -Stream $body -Value $p.Q
        Write-DerInteger -Stream $body -Value $p.DP
        Write-DerInteger -Stream $body -Value $p.DQ
        Write-DerInteger -Stream $body -Value $p.InverseQ
        $bodyBytes = $body.ToArray()
        $seq.WriteByte(0x30)
        Write-DerLength -Stream $seq -Length $bodyBytes.Length
        $seq.Write($bodyBytes, 0, $bodyBytes.Length)
        return ConvertTo-Pem -Label 'RSA PRIVATE KEY' -Bytes $seq.ToArray()
    } finally {
        $body.Dispose()
        $seq.Dispose()
    }
}

$parsedIp = [System.Net.IPAddress]::Parse($IpAddress)
if ($parsedIp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
    throw 'Use the PC Wi-Fi IPv4 address, not the ESP32 IP.'
}
$certPath = Join-Path $PSScriptRoot 'dev-cert.pem'
$keyPath = Join-Path $PSScriptRoot 'dev-key.pem'
if ((Test-Path -LiteralPath $certPath) -or (Test-Path -LiteralPath $keyPath)) {
    throw 'Certificate files already exist. Preserve them before generating a replacement.'
}
# Create only files; do not install a root CA or change browser/OS trust.
# tools/*.pem is gitignored and the HUD server never serves tools/ files.
$rsa = [System.Security.Cryptography.RSA]::Create(2048)
$certificate = $null
try {
    $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=CN360 PICO Local Development', $rsa,
        [System.Security.Cryptography.HashAlgorithmName]::SHA256,
        [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $san.AddIpAddress($parsedIp)
    $san.AddIpAddress([System.Net.IPAddress]::Loopback)
    $san.AddDnsName('localhost')
    $request.CertificateExtensions.Add($san.Build())
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
        ([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment), $true))
    $usage = [System.Security.Cryptography.OidCollection]::new()
    $null = $usage.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usage, $false))
    $certificate = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(14))
    $certPem = if ($null -ne $certificate.PSObject.Methods['ExportCertificatePem']) {
        $certificate.ExportCertificatePem()
    } else {
        ConvertTo-Pem -Label 'CERTIFICATE' -Bytes $certificate.RawData
    }
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        $certSha256 = [System.BitConverter]::ToString($sha256.ComputeHash($certificate.RawData)).Replace('-', '')
    } finally {
        $sha256.Dispose()
    }
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    # Write the key first and the certificate last. Never log private key bytes.
    [System.IO.File]::WriteAllText($keyPath, (Export-RsaPrivateKeyPem -Rsa $rsa), $utf8NoBom)
    [System.IO.File]::WriteAllText($certPath, $certPem, $utf8NoBom)
    Write-Output "HTTPS certificate prepared for PC $IpAddress (14 days)."
    Write-Output "Certificate SHA256: $certSha256"
    Write-Output "Headset URL: https://${IpAddress}:8443/?xrdebug=1"
    Write-Output 'This is a self-signed local development certificate. Browser trust must be reviewed on the headset.'
} finally {
    if ($null -ne $certificate) { $certificate.Dispose() }
    $rsa.Dispose()
}
