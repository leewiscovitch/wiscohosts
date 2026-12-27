# RDCleanPath test vectors

`vectors.json` holds the DER byte strings of IronRDP's own tests, as hex, read from
`crates/ironrdp-testsuite-core/tests/rdcleanpath.rs` in `Devolutions/IronRDP` at commit
`148a65df2f089d6ee436b2519f02b5dbb81ea157` (2026-12-22). The field numbers were read from
`crates/ironrdp-rdcleanpath/src/lib.rs` at the same commit.

What each vector is, as that file builds it:

- `REQUEST_DER`: a request; X.224 `deadbeff`, destination `destination`, proxy auth `proxy auth`, preconnection
  blob `PCB`
- `VMCONNECT_REQUEST_DER`: a VMConnect request (no X.224), which hostx refuses
- `RESPONSE_SUCCESS_DER`: a response; X.224 `deadbeff`, three certificates `deadbeff`, server address
  (a private IPv4 address of IronRDP's test)
- `VMCONNECT_RESPONSE_DER`: a VMConnect response (no X.224)
- `RESPONSE_HTTP_ERROR_DER`: an error; code 1, HTTP status 500
- `RESPONSE_TLS_ERROR_DER`: an error; code 1, TLS alert 48

The vectors are IronRDP's, by its authors, under MIT or Apache-2.0 (the repository's `LICENSE-MIT` and
`LICENSE-APACHE`).
