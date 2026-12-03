export function organizationSms(service, user, grants) {
  const common = service.overview(false);
  const paired = service.devices.routes().filter(sim => sim.device);
  const allowed = paired.filter(sim => grants.granted(sim.id, user.uid, "send"));
  return {
    ...common,
    connected: common.connected || paired.length > 0,
    senders: allowed.map(sim => ({ name: sim.name || sim.sender, online: service.devices.online(sim) })),
  };
}
