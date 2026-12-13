This self-signed certificate and private key are public test fixtures, never
production credentials. The certificate is issued only to `localhost`; tests
explicitly trust it to verify STARTTLS upgrades and certificate-name checks.
It was generated with OpenSSL for ten years. Regenerate both files when needed:

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout server-key.pem -out server-cert.pem \
  -days 3650 -subj '/CN=localhost' -addext 'subjectAltName=DNS:localhost'
```

Tests never disable certificate validation or alter the process trust store.
