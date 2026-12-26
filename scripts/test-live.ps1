# Tests orders, payments and rider locations against a running server.
#
#   powershell -ExecutionPolicy Bypass -File scripts\test-live.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\test-live.ps1 -BaseUrl http://localhost:3000 -Secret local-dev-webhook-secret
#
# Add -WaitForOffline to also check that a silent rider goes offline. It takes 61 seconds longer.
#
# The server needs EVAL_HOOKS_ENABLED=true. It creates a few test users and orders.
# The default secret is the public test value from docs/BRIEF.md.
param(
  [string]$BaseUrl = 'https://tomato-production-ad893690.up.railway.app',
  [string]$Secret = 'whsec_aiopen_r2_test',
  [switch]$WaitForOffline
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$client = New-Object System.Net.Http.HttpClient
$client.Timeout = [TimeSpan]::FromSeconds(30)
$script:passed = 0
$script:failed = 0

function Send($Method, $Path, $Token, $Json, $Headers = @{}) {
  $request = New-Object System.Net.Http.HttpRequestMessage ((New-Object System.Net.Http.HttpMethod $Method), "$BaseUrl$Path")
  if ($Token) { [void]$request.Headers.TryAddWithoutValidation('Authorization', "Bearer $Token") }
  foreach ($name in $Headers.Keys) {
    [void]$request.Headers.TryAddWithoutValidation($name, $Headers[$name])
  }
  if ($Json) {
    $request.Content = New-Object System.Net.Http.StringContent ($Json, [Text.Encoding]::UTF8, 'application/json')
  }
  $response = $client.SendAsync($request).GetAwaiter().GetResult()
  $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  $body = $null
  # A host that is still starting may answer with a web page instead of JSON.
  $isJson = $response.Content.Headers.ContentType -and $response.Content.Headers.ContentType.MediaType -eq 'application/json'
  if ($text -and $isJson) { $body = $text | ConvertFrom-Json }
  return [pscustomobject]@{ Status = [int]$response.StatusCode; Body = $body }
}

function Place($Key, $Quantity = 2) {
  $json = '{"restaurant_id":"' + $restaurant.id + '","items":[' +
    '{"name":"Masala dosa","quantity":' + $Quantity + ',"price":89.5},' +
    '{"name":"Filter coffee","quantity":1,"price":30}]}'
  return Send 'POST' '/api/orders' $customer.token $json @{ 'Idempotency-Key' = $Key }
}

function SetStatus($OrderId, $Status, $Actor) {
  return Send 'POST' "/api/orders/$OrderId/status" $Actor.token ('{"status":"' + $Status + '"}')
}

function Pay($OrderId, $Amount, $EventId, $SigningSecret = $Secret, $AgeSeconds = 0) {
  $culture = [Globalization.CultureInfo]::InvariantCulture
  $json = '{"id":"' + $EventId + '","type":"payment.succeeded","data":{"order_id":"' +
    $OrderId + '","amount":' + ([double]$Amount).ToString($culture) + '}}'
  $time = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $AgeSeconds
  $hmac = New-Object System.Security.Cryptography.HMACSHA256
  $hmac.Key = [Text.Encoding]::UTF8.GetBytes($SigningSecret)
  $hash = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("$time.$json"))
  $hex = ([BitConverter]::ToString($hash) -replace '-', '').ToLower()
  return Send 'POST' '/api/payments/webhook' $null $json @{ 'X-Signature' = "t=$time,v1=$hex" }
}

function Ping($RiderId, $Actor, $Lat = 18.5204) {
  $json = '{"lat":' + ([double]$Lat).ToString([Globalization.CultureInfo]::InvariantCulture) + ',"lng":73.8567}'
  return Send 'POST' "/api/riders/$RiderId/location" $Actor.token $json
}

function Check($Name, $Expected, $Actual) {
  if ("$Expected" -eq "$Actual") {
    $script:passed++
    Write-Host "  PASS  $Name" -ForegroundColor Green
  } else {
    $script:failed++
    Write-Host "  FAIL  $Name (expected $Expected, got $Actual)" -ForegroundColor Red
  }
}

function NewId { return [guid]::NewGuid().ToString() }

# The newest routes this script needs. Add to this list when a step adds routes.
$newestRoutes = @('/api/orders/{id}/status', '/api/payments/webhook', '/api/riders/{id}', '/api/riders/{id}/location')

Write-Host "Testing $BaseUrl"

$docs = Send 'GET' '/docs/json'
$routes = @()
if ($docs.Status -eq 200 -and $docs.Body) { $routes = @($docs.Body.paths.PSObject.Properties.Name) }
$missing = @($newestRoutes | Where-Object { $routes -notcontains $_ })
if ($missing.Count -gt 0) {
  Write-Host "deploy not finished: /docs/json (HTTP $($docs.Status)) is missing $($missing -join ', ')" -ForegroundColor Yellow
  Write-Host 'Wait until "railway service list" shows no build running, then run this again.'
  exit 1
}
Check 'health is ok' 'ok' (Send 'GET' '/health').Body.status

$near = '{"riders":2,"restaurants":2,"customers":2,"near":{"lat":18.52,"lng":73.85},"rider_capacity":2}'
$made = Send 'POST' '/api/eval/actors' $null $near
Check 'eval actors are created' 201 $made.Status
if ($made.Status -ne 201) { Write-Host 'Cannot go on without actors.'; exit 1 }
$customer, $otherCustomer = $made.Body.customers
$restaurant, $otherRestaurant = $made.Body.restaurants
$rider, $otherRider = $made.Body.riders

Write-Host "`nPlacing an order"
$key = NewId
$first = Place $key
$id = $first.Body.id
Check 'a new order is 201' 201 $first.Status
Check 'it starts as PLACED' 'PLACED' $first.Body.status
Check 'the server works out the total' 209 $first.Body.total
$repeat = Place $key
Check 'the same key again is 200' 200 $repeat.Status
Check 'and returns the same order' $id $repeat.Body.id
Check 'the same key with another body is 409' 409 (Place $key 5).Status
Check 'another customer cannot read it' 403 (Send 'GET' "/api/orders/$id" $otherCustomer.token).Status
Check 'no token is 401' 401 (Send 'GET' "/api/orders/$id").Status

Write-Host "`nPaying for it"
Check 'accepting before payment is 409' 409 (SetStatus $id 'ACCEPTED' $restaurant).Status
$payment = NewId
Check 'a forged signature is 401' 401 (Pay $id 209 $payment 'a-wrong-secret').Status
Check 'a 6 minute old signature is 401' 401 (Pay $id 209 $payment $Secret 360).Status
Check 'a wrong amount is 409' 409 (Pay $id 1 $payment).Status
$paid = Pay $id 209 $payment
Check 'the real payment is 200' 200 $paid.Status
Check 'and is applied' 'applied' $paid.Body.result
$again = Pay $id 209 $payment
Check 'the same event again is 200' 200 $again.Status
Check 'and changes nothing' 'duplicate' $again.Body.result
$order = (Send 'GET' "/api/orders/$id" $customer.token).Body
Check 'the order is paid' $true $order.paid
Check 'and still PLACED' 'PLACED' $order.status

Write-Host "`nMoving it along"
Check 'another restaurant cannot accept' 403 (SetStatus $id 'ACCEPTED' $otherRestaurant).Status
Check 'skipping to READY is 409' 409 (SetStatus $id 'READY' $restaurant).Status
Check 'the restaurant accepts' 'ACCEPTED' (SetStatus $id 'ACCEPTED' $restaurant).Body.status
Check 'the customer can no longer cancel' 409 (SetStatus $id 'CANCELLED' $customer).Status
Check 'the restaurant marks it ready' 'READY' (SetStatus $id 'READY' $restaurant).Body.status
Check 'an unassigned rider cannot pick it up' 403 (SetStatus $id 'PICKED_UP' $rider).Status
Check 'the restaurant can still cancel' 'CANCELLED' (SetStatus $id 'CANCELLED' $restaurant).Body.status

Write-Host "`nPaying after cancelling"
$late = (Place (NewId)).Body.id
Check 'the customer cancels' 'CANCELLED' (SetStatus $late 'CANCELLED' $customer).Body.status
Check 'the late payment is recorded' 'applied' (Pay $late 209 (NewId)).Body.result
$order = (Send 'GET' "/api/orders/$late" $customer.token).Body
Check 'the order stays CANCELLED' 'CANCELLED' $order.status
Check 'and shows as paid' $true $order.paid

Write-Host "`nRider locations"
$riderPath = "/api/riders/$($rider.id)"
Check 'a new rider is offline' $false (Send 'GET' $riderPath $rider.token).Body.online
Check 'a ping is 200' 200 (Ping $rider.id $rider).Status
$seen = (Send 'GET' $riderPath $rider.token).Body
Check 'the rider is now online' $true $seen.online
Check 'at the latitude just sent' 18.5204 $seen.position.lat
Check 'and has a last-seen time' $true ([bool]$seen.last_seen_at)
Check 'a second ping moves the rider' 18.53 (Ping $rider.id $rider 18.53).Body.position.lat
Check 'another rider cannot send a ping for them' 403 (Ping $rider.id $otherRider).Status
Check 'another rider cannot see them' 403 (Send 'GET' $riderPath $otherRider.token).Status
Check 'a customer cannot send a ping' 403 (Ping $rider.id $customer).Status
Check 'a latitude of 91 is 400' 400 (Ping $rider.id $rider 91).Status
if ($WaitForOffline) {
  Write-Host '  Waiting 61 seconds without a ping...'
  Start-Sleep -Seconds 61
  $silent = (Send 'GET' $riderPath $rider.token).Body
  Check 'the silent rider is offline' $false $silent.online
  Check 'their last position is kept' 18.53 $silent.position.lat
  Check 'one ping brings them back' $true (Ping $rider.id $rider).Body.online
}

Write-Host "`n$($script:passed) passed, $($script:failed) failed"
Write-Host 'PICKED_UP and DELIVERED need an assigned rider, which arrives with dispatch in Step 5.'
if ($script:failed -gt 0) { exit 1 }
