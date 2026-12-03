// Disables Flutter/Dart's TLS certificate verification for Talenta (co.talenta),
// authorized internal testing only.
//
// Flutter apps bundle their own TLS stack (BoringSSL, compiled into
// libflutter.so) and bypass the Android/Java certificate store entirely -
// that's why a generic "Android SSL pinning bypass" script (hooking
// X509TrustManager / OkHttp CertificatePinner) has no effect here. This
// hooks BoringSSL's own verification entry points instead:
//
//   enum ssl_verify_result_t SSL_CTX_set_custom_verify(SSL_CTX *, int, callback)
//   enum ssl_verify_result_t SSL_set_custom_verify(SSL *, int, callback)
//
// Both take a callback of type: int (*)(SSL *, uint8_t *out_alert)
// returning ssl_verify_ok (0) on success. We replace the app-supplied
// callback with one that always returns 0, so every handshake is accepted
// regardless of which CA signed the server certificate (e.g. Burp's).

function hookFlutterTls() {
  const libflutter = Process.findModuleByName('libflutter.so');
  if (!libflutter) {
    console.log('[-] libflutter.so not yet loaded, retrying...');
    setTimeout(hookFlutterTls, 300);
    return;
  }
  console.log('[*] libflutter.so found at ' + libflutter.base);

  const alwaysOk = new NativeCallback(function (_ssl, _outAlert) {
    return 0; // ssl_verify_ok
  }, 'int', ['pointer', 'pointer']);

  ['SSL_CTX_set_custom_verify', 'SSL_set_custom_verify'].forEach((name) => {
    const addr = libflutter.findExportByName(name);
    if (!addr) {
      console.log(`[-] export not found: ${name}`);
      return;
    }
    Interceptor.attach(addr, {
      onEnter(args) {
        // args[0] = SSL_CTX* or SSL*, args[1] = mode, args[2] = callback
        args[2] = alwaysOk;
      },
    });
    console.log(`[+] hooked ${name} @ ${addr}`);
  });

  console.log('[*] Flutter TLS verification bypass installed.');
}

setImmediate(hookFlutterTls);
