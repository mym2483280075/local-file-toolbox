import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  define: {
    __SIMPLE_MODE__: 'false',
    __DISABLE_GITHUB_STARS__: 'false',
    __DISABLED_TOOLS__: '[]',
    __ENABLED_TOOLS__: '[]',
    __HEIC_ENABLED__: 'true',
    __EXTERNAL_ENGINES_ENABLED__: 'true',
    __DEFAULT_LANGUAGE__: '"en"',
    __BRAND_NAME__: '""',
    __ENGINE_VERSION__: '"test"',
  },
  test: {
    // Enable global test APIs (describe, it, expect, etc.)
    globals: true,

    // Simulate browser environment
    environment: 'jsdom',

    // Setup files to run before tests
    setupFiles: ['./src/tests/setup.ts'],

    // Coverage configuration
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './coverage',
      exclude: [
        'node_modules/',
        'src/tests/',
        'dist/',
        '*.config.ts',
        '*.config.js',
        '**/*.d.ts',
        'public/',
        'scripts/',
      ],
      // Set thresholds (optional)
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },

    // Include/exclude patterns
    include: ['src/**/*.{test,spec}.{js,ts}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],

    // Test timeout
    testTimeout: 10000,

    // Watch options
    watch: false,
  },

  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
});
