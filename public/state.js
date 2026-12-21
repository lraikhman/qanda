// What the admin screens share.
export const state = { me: { email: '', name: '' }, settings: null };

export async function refreshSettings(api) {
  state.settings = await api('GET', '/api/admin/settings');
  state.me = state.settings.me;
  return state.settings;
}
