@ui
Feature: Plugin navigation
  As a user
  I want plugins to appear in the sidebar with their configured title and icon
  So that I can find them

  Background:
    Given I am on the dashboard page

  @smoke
  Scenario: ASCII plugin nav shows title 'ASCII' and terminal icon
    Then the sidebar link "ascii" should have the title "ASCII" and the "terminal" icon
