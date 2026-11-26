# EasySubway Platform

### The service operations layer that keeps EasySubway available, reliable, and ready to recover.

EasySubway Platform handles automated deployment, health checks, service monitoring, and data backup for EasySubway production services.

<br>

[ English ] | [ 🇰🇷 한국어 ](./README.ko.md)

<br>

## What Platform manages

- **Predictable releases**: Rolls out reviewed backend builds and updated transit data packages smoothly without disrupting riders.
- **Health checks**: Verifies database connectivity and service availability before routing live user traffic.
- **Zero-downtime traffic transitions**: Switches traffic cleanly to updated service instances and retires older processes.
- **Fail-closed safety stops**: Halts a rollout immediately when required settings or readiness conditions are not met, protecting live traffic.
- **Monitoring and recovery**: Tracks service availability, alerts operators on anomalies, and maintains encrypted off-instance backups for rapid recovery.

## Current scope

EasySubway Platform operates the production service environment that powers accessible subway route guidance and facility issue reporting across South Korea.

Contact: [aquila@aquilaxk.site](mailto:aquila@aquilaxk.site)
