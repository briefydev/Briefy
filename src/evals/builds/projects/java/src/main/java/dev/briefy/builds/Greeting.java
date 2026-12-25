package dev.briefy.builds;

import org.apache.commons.lang3.StringUtils;

public final class Greeting {
  private Greeting() {}

  public static String of(String name) { return "Hello " + StringUtils.capitalize(name); }
}
