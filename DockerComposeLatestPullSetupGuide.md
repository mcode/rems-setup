# REMS published-image stack setup

Use [docker-compose-latest-pull.yml](docker-compose-latest-pull.yml) to run the 11 REMS services from published `ghcr.io/mcode/*:experimental` images. You only need Docker Compose and the `rems-setup` checkout. MongoDB initialization and the Keycloak realm come from their images.

The images support both Apple Silicon and Intel Macs. Use the same Compose command on either architecture.

## Start the stack

With Docker running, run the following from `rems-setup`. Bring down any other REMS stack first because they share the ports in `docker-compose-dev.yml`.

For live VSAC lookups, [set your UTS API key in `.env`](README.md#configure-a-vsac-api-key) before starting.

```bash
docker compose -p rems-latest-pull -f docker-compose-latest-pull.yml up
```

On a fresh machine, Compose pulls the images it needs and streams service logs in this terminal. Leave it open while you test.

## Test manually

1. In a second terminal, run `docker compose -p rems-latest-pull -f docker-compose-latest-pull.yml ps` and check that the services are running. Initial EHR startup and fixture loading can take a few minutes.
2. Open the [EHR gateway](http://localhost:3000), click **Launch**, sign in through Keycloak, and select John Snow. If patient search is empty on first startup, check that the EHR has finished loading its fixtures.
3. Follow the [prototype walkthrough](Verify-REMS-Integration-Prototype-Works.md) through signing a prescription, opening and submitting the SMART form, and checking the pharmacy order. The walkthrough also covers Pharmacy B and the optional intermediary check.
4. For container scans, run `docker compose -p rems-latest-pull -f docker-compose-latest-pull.yml images` to record the running image IDs. Use the ports in `ps` and the URLs in the walkthrough for website and API scans.

If a service stalls or exits, use `docker compose -p rems-latest-pull -f docker-compose-latest-pull.yml logs --tail 100 <service>`. For EHR startup and fixture loading, use `test-ehr` as the service name.

If the EHR URL opens a different application, check the host listeners with `lsof -nP -iTCP:3000 -sTCP:LISTEN`. A process bound to IPv6 loopback can still answer requests to `localhost:3000` on that address while Docker serves REMS over IPv4.

## Stop before switching stacks

Press **Ctrl+C** in the terminal running Compose to stop the services, then remove the stopped containers.

```bash
docker compose -p rems-latest-pull -f docker-compose-latest-pull.yml down
```

This frees the ports and keeps the MongoDB and Keycloak data.

## Repull after an image update

Once the updated image has been published to its `:experimental` tag, run this from `rems-setup`.

```bash
docker compose -p rems-latest-pull -f docker-compose-latest-pull.yml up --pull always --force-recreate
```

`--pull always` checks GHCR for each configured tag, even when the image is already cached locally. Docker downloads any layers it needs and reuses layers it already has. `--force-recreate` replaces the containers and preserves the MongoDB and Keycloak volumes. The logs stream in the terminal as they do on first startup. [Docker Compose up reference](https://docs.docker.com/reference/cli/docker/compose/up/)
