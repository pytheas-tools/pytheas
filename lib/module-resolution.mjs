import path from 'node:path';
import ts from 'typescript';

export function readCompilerOptions(configPath) {
  if (!configPath) return undefined;
  const { config } = ts.readConfigFile(configPath, ts.sys.readFile);
  if (!config) return undefined;
  return ts.parseJsonConfigFileContent(config, ts.sys, path.dirname(configPath)).options;
}

export function createModuleResolver(root, configPath, options, host) {
  const projects = [];
  if (configPath) {
    const configDirectory = path.dirname(configPath);
    const workspacePath = path.join(configDirectory, 'angular.json');
    if (ts.sys.fileExists(workspacePath)) {
      const { config } = ts.readConfigFile(workspacePath, ts.sys.readFile);
      for (const project of Object.values(config?.projects ?? {})) {
        const build = project?.architect?.build ?? project?.targets?.build;
        const tsConfig = build?.options?.tsConfig;
        if (typeof project?.sourceRoot !== 'string' || typeof tsConfig !== 'string') continue;
        const configured = readCompilerOptions(path.resolve(configDirectory, tsConfig));
        if (configured) {
          projects.push({
            folder: path.resolve(configDirectory, project.sourceRoot),
            settings: { ...options, ...configured },
          });
        }
      }
    }
  }
  projects.sort((a, b) => b.folder.length - a.folder.length);
  const cacheBySettings = new Map();
  function resolve(specifier, source, settings = options, redirectedReference) {
    const project = projects.find(({ folder }) => source.fileName.startsWith(folder + path.sep));
    const resolutionOptions = project?.settings ?? settings;
    if (!cacheBySettings.has(resolutionOptions)) {
      cacheBySettings.set(resolutionOptions, ts.createModuleResolutionCache(root, (file) => file, resolutionOptions));
    }
    const cache = cacheBySettings.get(resolutionOptions);
    const mode = ts.getModeForUsageLocation(source, specifier, resolutionOptions);
    return ts.resolveModuleName(specifier.text, source.fileName, resolutionOptions, host, cache, redirectedReference, mode);
  }
  if (projects.length) {
    host.resolveModuleNameLiterals = (specifiers, _fileName, redirected, settings, source) =>
      specifiers.map((specifier) => resolve(specifier, source, settings, redirected));
  }
  return resolve;
}
