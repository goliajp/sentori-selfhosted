// Resolve ESM-only packages in the isolated stable-latest toolchain.
export async function load(name){return (await import(name)).default;}
