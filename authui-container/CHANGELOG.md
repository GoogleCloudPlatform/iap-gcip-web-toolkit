
#v0.1.0

gcr.io/gcip-iap/authui@sha256:11a871958769d45544794db8c22af958279817a213717e4f793993cc6433bc99

Launch first version of the Cloud Run Hosted UI for IAP external identities.

#v0.1.1

gcr.io/gcip-iap/authui@sha256:7805cdc257ce5296aaa7ebe7addc16628fc6596a013d82c679b93983d7592a7d

Ensures that GCS bucket names for custom configs meet [bucket name requirements](https://cloud.google.com/storage/docs/naming-buckets#requirements).
This includes trimming characters beyond the 63 character limit and requiring the last character to be a letter or number.

#v0.1.2

gcr.io/gcip-iap/authui@sha256:a7dc58008bb7fb2510cb78c8c834f3b9d6ab9d03919b8c261bcb22e4cc7a848d

Updates `firebaseui` version. The latest update supports customization of IdP buttons like Google, Email, etc. This includes the ability to overwrite the entire button label via `fullLabel` field.

#v0.1.3

gcr.io/gcip-iap/authui@sha256:3e2c606a2cce4944c9f7e816dacc968e3306d0a3aea6f14892b9837241497273

Updates `gcip-iap` module dependency to handle browsers with 3P cookies and site data disabled.

#v0.1.4

gcr.io/gcip-iap/authui@sha256:5c3030f22afffba367c3106acb3674bbbee7be826c9b9de0c64e1b26885e64f6

Updates `firebaseui` version. The latest update supports customization of tenant selection buttons. This includes the ability to overwrite the entire button label via `fullLabel` field.

#v0.1.5

gcr.io/gcip-iap/authui@sha256:d74bcbc4ba8797da73bc98f1a2695625eb7df78eb5bb4405213265f8a2350baa

Fixes authui-container support in pre-Chromium Edge and IE 11 browsers.

#v0.1.6

gcr.io/gcip-iap/authui@sha256:b7d58fed82542e39f12ac7d920c61629bde7f8baa3ba7abc5b2def7c16f6cb57

Fixes unexpected fragment parsing when determining selected tenant info.

#v0.1.7

gcr.io/gcip-iap/authui@sha256:362f671689af6b265c8dbd59caf99d06fae1af425758df121f39e8193766d270

Updates `firebaseui`, `firebase` versions and ES6 firebase/app import.

#v0.1.8

gcr.io/gcip-iap/authui@sha256:fa6d5e92351a4683235b5aaf1e126509667954a2ad5afa01b5f73f4e09f41ce0

Updates `gcip-iap` module dependency to `0.1.4`.

#v0.1.9

gcr.io/gcip-iap/authui@sha256:db842770d654782001b7aba24532458fdb9ef9953b70ea2fcd162b2a133abf29

Updates `firebaseui` dependency version to `4.8.0` to support disabling new user sign up in email providers, disabling new user sign up via project settings and blocking functions.

#v0.1.10

gcr.io/gcip-iap/authui@sha256:c9bc65e24793d5f69bfd5bfa3b518defd80ee39ee1a0efedac99b2b2c6ffba07

Fixes GCS file/bucket not found error handling.

#v0.1.11

gcr.io/gcip-iap/authui@sha256:7703925296db259590bae47e7004118d75f1727a132b742e76991a8407755905

Updates `firebaseui` dependency version to `4.8.1` to provide UI support for all identity provider sign up operations when they are restricted by site administrators.

#v0.1.12

gcr.io/gcip-iap/authui@sha256:b87f3da6be2981a4182e6877855aec7c5d6c20c95c457877f2903cc47b27084f

Updates `gcip-iap` module dependency to `1.0.0`, `firebase` module to `9.6.0` and `firebaseui` to `6.0.0`.

#v0.1.13

gcr.io/gcip-iap/authui@sha256:ce274e63d3eb1e9ba526e6530a6ba6c8550ed746cfba2236941d648a31464e44

Use the login page URL as authDomain for Hosted UI to prevent cross origin storage access in signInWithRedirect.

##v1.0.0

gcr.io/gcip-iap/authui@sha256:9d60aa020b50949a8c91fb102813dc5a37887680baebe878a5236996a8691573

Use modular web SDK v9 to refactor IAP SDK.


#v1.0.1

gcr.io/gcip-iap/authui@sha256:27c7908ccc66941a89e4774a858d75d514a0422ab4d9b0600bd41332d9e57bd1

Update the admin UI to use the IAP page URL as the authDomain.


#v1.0.2

gcr.io/gcip-iap/authui@sha256:eca6362af482a523c3d7f889728c8c36e2ebbc394a1a5033666456b2fd2fa8ff

Updated authui-container to use latest IAP SDK.

#v1.0.3

gcr.io/gcip-iap/authui@sha256:ccd62095da439d2685df163eb2ce61ce7d709f7fb88bd98cedf3bcbe5fcfe218

Dependency version bump to fix known vulnerabilities in the older versions

#v1.0.4

gcr.io/gcip-iap/authui@sha256:1fdafdadd1c723cdcb7287984a90f7b5a156b0ffa292f162891df8cfd03682c0

Fix /versionz URL which  is supposed to display the version of authui-container.

#v1.0.5

gcr.io/gcip-iap/authui@sha256:160419e85324f51889bc9e6f972cdbaf61bec3c2d2accb883da9d579c5b4d7dd

Bump dependencies(http-proxy-middleware, tough-cookie, cookie, css-loader, @types/supertest) to fix vulnerabilities

#v1.0.6

gcr.io/gcip-iap/authui@sha256:a30838180fa67c34b0bb86f19d68d5ec4c0afbb60cb22fc5b0fa249ddc8d6b8a

Refreshed the container image with the latest OS updates.

#v1.0.7

gcr.io/gcip-iap/authui@sha256:072f3ef7c2eebb3a32b26ad784d1a8d10dd171838bc4db9e8b7cbb3712b1999e

Update multiple js dependency versions.

#v1.0.8

gcr.io/gcip-iap/authui@sha256:3c4353484d51d255ab8ed05d01a9415ccf743389c0a38ddb008ae6cef6dd082a

Update Admin page timeout to 60 seconds

#v1.0.10

gcr.io/gcip-iap/authui@

Update few javascript dependencies

#v1.0.11

gcr.io/gcip-iap/authui@

Bump firebase, protobufjs and few other dependencies

#v1.0.12

gcr.io/gcip-iap/authui@

Update gcip-iap and few other dependency versions

#v1.0.13

gcr.io/gcip-iap/authui@sha256:f7cf5e51cc662a729b1fa3ece5a29374e45c3203e8ef1c342ae504477022097a

Update dependency (undici, protobufjs, form-data, js-yaml, ws)

#v1.0.14

gcr.io/gcip-iap/authui@

Replaced request library with native http/https libraries

#v1.0.15

gcr.io/gcip-iap/authui@

Update dependencies to fix vulnerabilities (vm2, postcss, ip-address, undici, brace-expansion, nanoid)

#v1.0.16

gcr.io/gcip-iap/authui@sha256:a862b5989e953e5a03c852973125267691ed643ee4a945e6073a5035eda270ea

Update dependencies for vulnerability remediation (protobufjs, undici, brace-expansion, shell-quote, fast-uri, ip-address, nanoid, socket.io-parser, vm2, postcss)

#v1.0.17

gcr.io/gcip-iap/authui@sha256:0b6d268020ca06895638fc84b4fe877307cbe99d423ff8f262d96a6b00be2f79

Rebuild container image with updated global npm toolchain for vulnerability remediation (tar / CVE-2026-73566)

#v1.0.18

gcr.io/gcip-iap/authui@sha256:c352298cefc5bb4c42f6804e2db378dc79dde9d5d666c450e2018998a309ebce

Remove global npm tooling from runtime container for vulnerability remediation (tar / CVE-2026-73566)

#v1.0.19

gcr.io/gcip-iap/authui@sha256:264a006d3239900ac00cc59270b2a42131b3a3ebc81da2849c28f4011454b545

Update nanoid to 3.3.18 and exclude host node_modules from container build for vulnerability remediation (CVE-2026-67213)

#v1.0.20

gcr.io/gcip-iap/authui@sha256:267f77166a2ee546eff89f816fc16f846d65dc55cadee82735c9be01301d2e89

Remove unused perl-base from OS image for vulnerability remediation

#v1.0.21

gcr.io/gcip-iap/authui@sha256:72b1cb8bd84065dd79661bfefe84c1c50a19206848e5c31d404c5c211516ef07

Update qs to 6.16.0 for vulnerability remediation (CVE-2026-82417, CVE-2026-82562)


#v1.0.22

gcr.io/gcip-iap/authui@sha256:dabfddfac985f66b703599c70bef0933dc535f5217bb5bdfb9ee24e5ba0e2ade

Update OS dependencies (pcre2 10.42-1+deb12u1 for CVE-2026-86145)

#v1.0.23

gcr.io/gcip-iap/authui@sha256:1807aa3f8c6ed85d8c39b6ed960560443563a3d418b5ef1766aace0b5545c124

No-op update to verify new release pipeline

#v1.0.24

gcr.io/gcip-iap/authui@sha256:ab10baac2f2e1e2254374f49c92e66dca6c3911f6ed57754e923e7b542595f46

Update dependencies for vulnerability remediation (follow-redirects, proxy-addr, handlebars)

#v1.0.25

gcr.io/gcip-iap/authui@sha256:fa7aca1371774383298e4f8df48cbe7543dae604d5a938fceead4fc70fb6f69a

Update body-parser to 1.20.9 for vulnerability remediation (CVE-2026-111181)

#v1.0.26

gcr.io/gcip-iap/authui@sha256:0f52f24f5072cdc7f100fbb5b4bad358bfdd2f1cedd2c0a078162753711acf4c

Update qs to 6.16.1 for vulnerability remediation (CVE-2026-110816)

#v1.0.27

gcr.io/gcip-iap/authui@sha256:2e78543c7524f875b858848340cca1c2b237cdee3da514f7faae9b3e94e76cfb

Update follow-redirects to 1.16.2 for vulnerability remediation (CVE-2026-116689)

#v1.0.28

gcr.io/gcip-iap/authui@sha256:be585fb5943c4fa40b8f5361971a8a205e69a8a73ec4bf21fa17dc996316cf73

Update zlib to 1.3.dfsg+really1.3.1-1+deb13u1 in distroless base image for vulnerability remediation (CVE-2026-85091, CVE-2026-76844, CVE-2026-27171)

#v1.0.29

gcr.io/gcip-iap/authui@sha256:c58da12112303f26463de27f988d37654ee15b3f0cc00146c9586f5250790b52

Validate Host and X-Forwarded-Host headers against trusted IAP and Identity Platform domains and decouple cached default config to prevent authDomain cache poisoning.

#v1.1.0

gcr.io/gcip-iap/authui@sha256:051dcf5bc74cba0d175de9f3a391d0b6f7390131170ee6f0f6bdc0ddcec3afd9

Verify that auto-derived GCS configuration buckets belong to the current GCP project before reading or writing, harden configuration helpers and validator against prototype pollution, and sanitize raw GCS error details on admin endpoints. Breaking change: Cloud Run service accounts and `/admin` callers relying on the default auto-derived GCS bucket now require `storage.buckets.get` permission on that bucket; without it, `/config` logs a `WARNING` in Cloud Logging and falls back to the default in-memory configuration (HTTP 200) instead of loading `config.json`, and `/admin` fails closed with HTTP 403. Alternatively, set an explicit `GCS_BUCKET_NAME` or configure `UI_CONFIG` with `ALLOW_ADMIN=false`.

#v1.1.1

gcr.io/gcip-iap/authui@sha256:9497e07d31e9b5afbc7209ec7fbaa9dcc697fc29ee63f6cfead9a02c5d42b172

Update http-proxy-middleware to 2.0.12 for vulnerability remediation (CVE-2026-140102, CVE-2026-140103)

#v1.1.2

gcr.io/gcip-iap/authui@sha256:b95fe1fb38ebf147b1546fd24105063f2d001167dee601bccce6bcf28a96b104

Update glibc to 2.41-12+deb13u6 in distroless base image for vulnerability remediation (CVE-2026-121757, CVE-2026-115819, CVE-2026-100290, CVE-2026-84243, CVE-2026-126765, CVE-2026-136270, CVE-2026-124024, CVE-2026-121758)
