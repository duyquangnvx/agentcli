export const registryFlag = (name: string, registry: string): string => {
  const scope = name.startsWith("@") ? name.split("/")[0] : undefined;
  return scope ? `--${scope}:registry=${registry}` : `--registry=${registry}`;
};
